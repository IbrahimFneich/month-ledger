-- Month Ledger shared ledger: storage and the one function the app calls.
--
-- Access model: there are no user accounts. A ledger is opened by its code (a 100-bit random secret that the
-- two phones hold). Only a hash of the code is stored. The tables live in a schema the Data API does not
-- expose, so the only way in from outside is public.ml_sync, and it does nothing without a valid code.
-- Ledgers are created by hand (see the insert at the bottom), so nobody else can create one.

create schema if not exists ml;
revoke all on schema ml from public, anon, authenticated;

create table if not exists ml.ledgers (
  id         bigint generated always as identity primary key,
  key_hash   text not null unique,
  created_at timestamptz not null default now()
);

-- One row per entry, budget, category override or setting. data = null marks a deleted row, so the other
-- phone learns about the deletion. m is the phone's change time in ms: the newest change wins.
-- seq orders changes within a ledger, so a phone can ask for "everything after the last one I saw".
create table if not exists ml.items (
  ledger_id bigint not null references ml.ledgers on delete cascade,
  kind      text   not null check (kind in ('tx','budget','cat','meta')),
  id        text   not null check (length(id) between 1 and 64),
  data      jsonb,
  m         bigint not null,
  seq       bigint not null,
  primary key (ledger_id, kind, id)
);
create index if not exists items_ledger_seq on ml.items (ledger_id, seq);
create sequence if not exists ml.seq;

alter table ml.ledgers enable row level security;
alter table ml.items   enable row level security;
revoke all on all tables in schema ml from public, anon, authenticated;
revoke all on all sequences in schema ml from public, anon, authenticated;

-- Send this phone's changes, get back everything changed since p_since.
-- security definer on purpose: callers have no rights on the ml schema, and the code check below is the
-- authorization. An unknown code gets 'not_found' and touches nothing.
create or replace function public.ml_sync(p_key text, p_since bigint, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lid bigint;
  it  jsonb;
  n   int := 0;
  res jsonb;
  top bigint;
begin
  if p_key is null or length(p_key) not between 20 and 64 then
    raise exception 'not_found';
  end if;
  select l.id into lid from ml.ledgers l
   where l.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  if lid is null then
    raise exception 'not_found';
  end if;

  if p_items is not null and jsonb_typeof(p_items) = 'array' then
    n := jsonb_array_length(p_items);
  end if;
  if n > 500 then
    raise exception 'too_many';
  end if;

  if n > 0 then
    -- one writer per ledger at a time, so seq order is commit order and no reader can skip a change
    perform pg_advisory_xact_lock(7461, lid::int);
    if (select count(*) from ml.items i where i.ledger_id = lid) + n > 100000 then
      raise exception 'full';
    end if;
    for it in select * from jsonb_array_elements(p_items) loop
      if jsonb_typeof(it) <> 'object'
         or coalesce(it->>'kind', '') not in ('tx','budget','cat','meta')
         or length(coalesce(it->>'id', '')) not between 1 and 64
         or jsonb_typeof(it->'m') is distinct from 'number'
         or length(coalesce(it->>'data', '')) > 4000 then
        raise exception 'bad_item';
      end if;
      insert into ml.items as i (ledger_id, kind, id, data, m, seq)
      values (lid, it->>'kind', it->>'id', nullif(it->'data', 'null'::jsonb), (it->>'m')::bigint, nextval('ml.seq'))
      on conflict (ledger_id, kind, id) do update
        set data = excluded.data, m = excluded.m, seq = excluded.seq
        where i.m <= excluded.m;
    end loop;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('kind', i.kind, 'id', i.id, 'data', i.data, 'm', i.m) order by i.seq), '[]'::jsonb),
         coalesce(max(i.seq), 0)
    into res, top
    from ml.items i
   where i.ledger_id = lid and i.seq > coalesce(p_since, 0);

  return jsonb_build_object('seq', greatest(top, coalesce(p_since, 0)), 'items', res);
end;
$$;

-- nobody signs in to this app, so only the app's own (anon) role gets the door.
-- Supabase's security advisor flags a security definer function that anon can call; here that is the design.
revoke all on function public.ml_sync(text, bigint, jsonb) from public;
revoke execute on function public.ml_sync(text, bigint, jsonb) from authenticated;
grant execute on function public.ml_sync(text, bigint, jsonb) to anon;

-- To create a ledger, run this with the code in place of <CODE> (22 characters: ML + 20):
--   insert into ml.ledgers (key_hash) values (encode(sha256(convert_to('<CODE>', 'UTF8')), 'hex'));
-- To cut a phone off, give the ledger a new code the same way (update key_hash) and enter it on the phones you keep.
