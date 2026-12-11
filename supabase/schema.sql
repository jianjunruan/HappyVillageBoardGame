-- Happy Village board game loans: run this in Supabase → SQL Editor.
-- Safe to run again: re-running it upgrades an older setup (e.g. adds sets owned and loan quantities).
-- Everyone can see what is on loan; only users listed in public.admins can lend, return or change set counts.

-- Who is allowed to manage loans. Add rows here after creating the user in Authentication → Users.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  note text
);
alter table public.admins enable row level security;  -- no policies: not readable or writable from the website

-- True when the signed-in user is an admin. "security definer" lets the check read public.admins
-- even though website visitors can't.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- Per-game settings: how many sets the club has, where they are (venue / storage / owner's place), and the owner.
-- Games without a row count as 1 set, present at the venue.
create table if not exists public.game_copies (
  game_id text primary key,                               -- the game's "id" in data/games.json
  copies integer not null default 1
);
-- 0 sets is allowed: the game was given away, lost or sold, but stays in the catalogue.
alter table public.game_copies drop constraint if exists game_copies_copies_check;   -- old rule: at least 1
alter table public.game_copies drop constraint if exists game_copies_copies_range;
alter table public.game_copies add constraint game_copies_copies_range check (copies between 0 and 99);
-- How many of the sets are in storage (仓库); the rest are present at the venue (在场).
alter table public.game_copies add column if not exists storage_copies integer not null default 0;
-- Upgrade from the one-location-per-game version: a game marked 'storage' had all its sets in storage.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'game_copies' and column_name = 'location') then
    update public.game_copies set storage_copies = copies where location = 'storage';
    alter table public.game_copies drop column location;
  end if;
end;
$$;
-- Who owns the game (free text, e.g. a member who lends it to the club); blank = the club.
alter table public.game_copies add column if not exists owner text;
-- How many of the sets are kept at the owner's place (only possible when an owner is filled in).
alter table public.game_copies add column if not exists owner_copies integer not null default 0;
alter table public.game_copies drop constraint if exists game_copies_owner_length;
alter table public.game_copies add constraint game_copies_owner_length check (owner is null or char_length(owner) <= 60);
-- Present (在场) = copies - storage_copies - owner_copies, so the two can't add up to more than copies.
alter table public.game_copies drop constraint if exists game_copies_storage_range;
alter table public.game_copies add constraint game_copies_storage_range
  check (storage_copies >= 0 and owner_copies >= 0 and storage_copies + owner_copies <= copies);
-- Shares another game's Happy Village rulebook (e.g. an expansion uses its base game's).
-- null = use "rulebookFrom" in games.json; '' = shares with none; '<game id>' = uses that game's rulebook.
alter table public.game_copies add column if not exists rulebook_from text;
alter table public.game_copies drop constraint if exists game_copies_rulebook_from;
alter table public.game_copies add constraint game_copies_rulebook_from
  check (rulebook_from is null or (char_length(rulebook_from) <= 100 and rulebook_from <> game_id));
alter table public.game_copies drop constraint if exists game_copies_owner_sets;
alter table public.game_copies add constraint game_copies_owner_sets
  check (owner_copies = 0 or coalesce(trim(owner), '') <> '');

create table if not exists public.loans (
  id bigint generated always as identity primary key,
  game_id text not null,                                  -- the game's "id" in data/games.json
  borrower text not null check (char_length(trim(borrower)) between 1 and 60),
  loaned_at timestamptz not null default now(),
  due_date date,
  returned_at timestamptz,                                -- null = still on loan
  loaned_by uuid default auth.uid()
);
-- How many sets this loan covers (added in the "sets owned" upgrade).
alter table public.loans add column if not exists quantity integer not null default 1 check (quantity between 1 and 99);

-- Several people can borrow the same game now, as long as enough sets are left (checked below).
drop index if exists public.loans_one_open_per_game;
create index if not exists loans_game_history on public.loans (game_id, loaned_at desc);
create index if not exists loans_open on public.loans (game_id) where returned_at is null;

-- Sets of a game currently on loan.
create or replace function public.sets_on_loan(p_game_id text)
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(quantity), 0)::integer from public.loans where game_id = p_game_id and returned_at is null;
$$;

-- A new loan can't take more sets than are left. The lock stops two admins lending the last set at the same moment.
create or replace function public.check_sets_available()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  owned integer;
  out_now integer;
begin
  perform pg_advisory_xact_lock(hashtext('hv-game:' || new.game_id));
  -- Loans can be backdated (recorded late), but not dated in the future.
  if new.loaned_at > now() + interval '1 day' then
    raise exception 'The loan date can''t be in the future' using errcode = 'HVC03';
  end if;
  if new.due_date is not null and new.due_date < new.loaned_at::date - 1 then
    raise exception 'The due date is before the loan date' using errcode = 'HVC04';
  end if;
  owned := coalesce((select copies from public.game_copies where game_id = new.game_id), 1);
  out_now := public.sets_on_loan(new.game_id);
  if out_now + new.quantity > owned then
    raise exception 'Only % of % sets are available', greatest(owned - out_now, 0), owned
      using errcode = 'HVC01';
  end if;
  return new;
end;
$$;
drop trigger if exists loans_check_sets on public.loans;
create trigger loans_check_sets before insert on public.loans
  for each row execute function public.check_sets_available();

-- The number of sets owned can't drop below the number currently on loan.
create or replace function public.check_copies_cover_loans()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  out_now integer;
begin
  perform pg_advisory_xact_lock(hashtext('hv-game:' || new.game_id));
  out_now := public.sets_on_loan(new.game_id);
  if new.copies < out_now then
    raise exception '% sets are on loan, so the club must own at least that many', out_now
      using errcode = 'HVC02';
  end if;
  return new;
end;
$$;
drop trigger if exists game_copies_check on public.game_copies;
create trigger game_copies_check before insert or update on public.game_copies
  for each row execute function public.check_copies_cover_loans();

-- Access rules.
alter table public.loans enable row level security;
alter table public.game_copies enable row level security;

drop policy if exists "Anyone can view loans" on public.loans;
create policy "Anyone can view loans" on public.loans
  for select using (true);

drop policy if exists "Admins can lend" on public.loans;
create policy "Admins can lend" on public.loans
  for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins can return" on public.loans;
create policy "Admins can return" on public.loans
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Anyone can view sets owned" on public.game_copies;
create policy "Anyone can view sets owned" on public.game_copies
  for select using (true);

drop policy if exists "Admins can add sets owned" on public.game_copies;
create policy "Admins can add sets owned" on public.game_copies
  for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins can change sets owned" on public.game_copies;
create policy "Admins can change sets owned" on public.game_copies
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- No delete policies: loan history can't be deleted from the website (you can still clean up in the Table Editor).

-- Rulebooks: a public Storage bucket with one PDF per game (<game id>.pdf), max 50 MB (the free plan's limit).
-- Anyone can open and list them; only admins can upload, replace or delete.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rulebooks', 'rulebooks', true, 52428800, array['application/pdf'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Anyone can list rulebooks" on storage.objects;
create policy "Anyone can list rulebooks" on storage.objects
  for select using (bucket_id = 'rulebooks');

drop policy if exists "Admins can upload rulebooks" on storage.objects;
create policy "Admins can upload rulebooks" on storage.objects
  for insert to authenticated with check (bucket_id = 'rulebooks' and public.is_admin());

drop policy if exists "Admins can replace rulebooks" on storage.objects;
create policy "Admins can replace rulebooks" on storage.objects
  for update to authenticated using (bucket_id = 'rulebooks' and public.is_admin())
  with check (bucket_id = 'rulebooks' and public.is_admin());

drop policy if exists "Admins can delete rulebooks" on storage.objects;
create policy "Admins can delete rulebooks" on storage.objects
  for delete to authenticated using (bucket_id = 'rulebooks' and public.is_admin());

-- 剧本杀 files (games with category "roleplay" in games.json): uploaded into the PRIVATE Storage bucket
-- "script-files" (<game id>/<random>.<ext>), so a script's booklets and clues don't get spoiled. Only admins and the
-- script's hosts (主持人, registered players an admin adds per game) can list and open them; only admins upload or
-- delete. Everyone can see who hosts a script. (Files uploaded before this went into the public "rulebooks" bucket;
-- the website no longer shows those for 剧本杀 and admins should delete them there.)
create table if not exists public.script_hosts (
  game_id text not null check (char_length(game_id) between 1 and 100),
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (game_id, user_id)
);
-- True when the signed-in player hosts this script.
create or replace function public.is_script_host(p_game text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (select 1 from public.script_hosts where game_id = p_game and user_id = auth.uid());
$$;
alter table public.script_hosts enable row level security;
drop policy if exists "Anyone can view script hosts" on public.script_hosts;
create policy "Anyone can view script hosts" on public.script_hosts for select using (true);
drop policy if exists "Admins can add script hosts" on public.script_hosts;
create policy "Admins can add script hosts" on public.script_hosts for insert to authenticated with check (public.is_admin());
drop policy if exists "Admins can remove script hosts" on public.script_hosts;
create policy "Admins can remove script hosts" on public.script_hosts for delete to authenticated using (public.is_admin());
revoke all on public.script_hosts from anon, authenticated;
grant select (game_id, user_id, created_at) on public.script_hosts to anon, authenticated;
grant insert (game_id, user_id) on public.script_hosts to authenticated;  -- admins only (policy)
grant delete on public.script_hosts to authenticated;                    -- admins only (policy)
revoke execute on function public.is_script_host(text) from public;
grant execute on function public.is_script_host(text) to anon, authenticated;

-- The files' names as shown on the site (the stored names are random). Admins and the script's hosts only.
create table if not exists public.script_files (
  id bigint generated always as identity primary key,
  game_id text not null check (char_length(game_id) between 1 and 100),
  name text not null check (char_length(trim(name)) between 1 and 120),
  path text not null unique check (path ~ '^[a-z0-9-]{1,100}/[0-9a-f]{24}\.(pdf|jpg|png|webp)$'),
  size bigint check (size is null or size >= 0),
  created_at timestamptz not null default now()
);
create index if not exists script_files_by_game on public.script_files (game_id, created_at);
alter table public.script_files enable row level security;
drop policy if exists "Admins and hosts can view script files" on public.script_files;
create policy "Admins and hosts can view script files" on public.script_files for select to authenticated
  using (public.is_admin() or public.is_script_host(game_id));
drop policy if exists "Admins can add script files" on public.script_files;
create policy "Admins can add script files" on public.script_files for insert to authenticated
  with check (public.is_admin() and split_part(path, '/', 1) = game_id);
drop policy if exists "Admins can rename script files" on public.script_files;
create policy "Admins can rename script files" on public.script_files for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete script files" on public.script_files;
create policy "Admins can delete script files" on public.script_files for delete to authenticated using (public.is_admin());
revoke all on public.script_files from anon, authenticated;
grant select (id, game_id, name, path, size, created_at) on public.script_files to authenticated;
grant insert (game_id, name, path, size) on public.script_files to authenticated;  -- admins only (policy)
grant update (name) on public.script_files to authenticated;                       -- admins only (policy)
grant delete on public.script_files to authenticated;                              -- admins only (policy)

-- The private bucket (public = false: no public links; opened with short-lived signed links). PDFs and pictures,
-- up to 50 MB each.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('script-files', 'script-files', false, 52428800, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "Admins and hosts can open script files" on storage.objects;
create policy "Admins and hosts can open script files" on storage.objects for select to authenticated
  using (bucket_id = 'script-files' and (public.is_admin() or public.is_script_host(split_part(name, '/', 1))));
drop policy if exists "Admins can upload script files" on storage.objects;
create policy "Admins can upload script files" on storage.objects for insert to authenticated
  with check (bucket_id = 'script-files' and public.is_admin());
drop policy if exists "Admins can replace script files" on storage.objects;
create policy "Admins can replace script files" on storage.objects for update to authenticated
  using (bucket_id = 'script-files' and public.is_admin()) with check (bucket_id = 'script-files' and public.is_admin());
drop policy if exists "Admins can delete script files" on storage.objects;
create policy "Admins can delete script files" on storage.objects for delete to authenticated
  using (bucket_id = 'script-files' and public.is_admin());

-- Game score records (the Flip 7 scorer and score.html). Anyone can save a finished game and everyone can see them;
-- only admins can change or delete a record afterwards (e.g. fix a name, or remove a test or a duplicate).
create table if not exists public.game_scores (
  id bigint generated always as identity primary key,
  game_id text not null check (char_length(game_id) between 1 and 100),  -- the game's "id" in data/games.json
  played_at timestamptz not null default now(),
  target integer check (target between 1 and 100000),                      -- points needed to win (Flip 7: 200)
  -- [{ "name": "小明", "total": 213 }, ...] in seating order
  -- (Age of Innovation also has optional "faction" and "terrain" keys, e.g. "monks" and "lake"; games played in sides
  -- have "team", e.g. "wolves")
  -- How the game was won is in details.mode (see js/scoreboard.js): none = highest score; "low" = lowest score;
  -- "win" / "teams" / "coop" = no scores, total is 1 (won) or 0. top_score is always the winning value.
  players jsonb not null,
  -- one array per round, one cell per player (same order): { "s": score, "b": true if bust, "f": true if Flip 7 }
  rounds jsonb not null default '[]',
  winner text not null check (char_length(winner) between 1 and 400),    -- names joined with "、" on a tie
  top_score integer not null,
  round_count integer not null check (round_count between 0 and 500)
);
-- The day the game was played (picked by the player, today by default). Older Flip 7 records leave it empty.
alter table public.game_scores add column if not exists played_on date;
-- Choices about the whole game, e.g. SETI's alien species: { "aliens": ["mascamites", "anomalies"] }.
alter table public.game_scores add column if not exists details jsonb not null default '{}';
create index if not exists game_scores_by_game on public.game_scores (game_id, played_at desc);

-- Checks the shape of a record (new or changed), and slows down floods: at most 30 new records a minute across the site.
create or replace function public.check_game_score()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  p jsonb;
begin
  if tg_op = 'INSERT' then
    new.played_at := now();  -- always the time it was first saved
  else
    new.played_at := old.played_at;
    new.game_id := old.game_id;  -- a record stays with its game
  end if;
  if jsonb_typeof(new.players) <> 'array' or jsonb_array_length(new.players) not between 1 and 30 then
    raise exception 'players must list 1 to 30 players' using errcode = 'HVS01';
  end if;
  for p in select * from jsonb_array_elements(new.players) loop
    if jsonb_typeof(p -> 'name') <> 'string' or char_length(trim(p ->> 'name')) not between 1 and 30
       or jsonb_typeof(p -> 'total') <> 'number' then
      raise exception 'each player needs a name (1-30 characters) and a total' using errcode = 'HVS01';
    end if;
    if char_length(coalesce(p ->> 'faction', '')) > 40 or char_length(coalesce(p ->> 'terrain', '')) > 40
       or char_length(coalesce(p ->> 'team', '')) > 40 then
      raise exception 'faction, terrain and team must be 40 characters or fewer' using errcode = 'HVS01';
    end if;
  end loop;
  if jsonb_typeof(new.rounds) <> 'array' or jsonb_array_length(new.rounds) > 500 or pg_column_size(new.rounds) > 100000 then
    raise exception 'too many rounds' using errcode = 'HVS01';
  end if;
  if jsonb_typeof(new.details) <> 'object' or pg_column_size(new.details) > 4000 then
    raise exception 'details must be a small object' using errcode = 'HVS01';
  end if;
  if new.played_on is not null and (new.played_on < date '2000-01-01' or new.played_on > current_date + 1) then
    raise exception 'the game date can not be in the future' using errcode = 'HVS01';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('hv-scores'));
    if (select count(*) from public.game_scores where played_at > now() - interval '1 minute') >= 30 then
      raise exception 'Too many records saved just now, try again in a minute' using errcode = 'HVS02';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists game_scores_check on public.game_scores;
create trigger game_scores_check before insert or update on public.game_scores
  for each row execute function public.check_game_score();

alter table public.game_scores enable row level security;
drop policy if exists "Anyone can view scores" on public.game_scores;
create policy "Anyone can view scores" on public.game_scores
  for select using (true);
drop policy if exists "Anyone can save scores" on public.game_scores;
create policy "Anyone can save scores" on public.game_scores
  for insert to anon, authenticated with check (true);
drop policy if exists "Admins can change scores" on public.game_scores;
create policy "Admins can change scores" on public.game_scores
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete scores" on public.game_scores;
create policy "Admins can delete scores" on public.game_scores
  for delete to authenticated using (public.is_admin());

-- Open the tables to the website. Needed when "Automatically expose new tables" is off
-- (recommended); harmless if it is on. The policies above still decide which rows each user can see or change.
-- public.admins gets no grants, so the website can never read or change the admin list.
grant usage on schema public to anon, authenticated;
grant select on public.loans, public.game_copies to anon, authenticated;
grant insert (game_id, borrower, due_date, quantity, loaned_at) on public.loans to authenticated;  -- loaned_at: for backdating
grant update (returned_at) on public.loans to authenticated;
grant insert (game_id, copies, storage_copies, owner, owner_copies, rulebook_from) on public.game_copies to authenticated;
grant update (game_id, copies, storage_copies, owner, owner_copies, rulebook_from) on public.game_copies to authenticated;  -- "insert or update" (upsert) needs every column
grant select on public.game_scores to anon, authenticated;
grant insert (game_id, played_on, details, target, players, rounds, winner, top_score, round_count) on public.game_scores to anon, authenticated;
grant update (played_on, details, target, players, rounds, winner, top_score, round_count) on public.game_scores to authenticated;  -- admins only (policy above)
grant delete on public.game_scores to authenticated;  -- the policy above limits it to admins
grant execute on function public.is_admin() to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Events and sign-ups (events.html). Admins publish events; at an event anyone can open a table for a game
-- (from the catalogue or typed in) or join one. Visitors have no accounts: each browser makes a random secret
-- ("token") and sends it when joining, and only that secret can take the person off the table again.
create table if not exists public.events (
  id bigint generated always as identity primary key,
  title text not null check (char_length(trim(title)) between 1 and 80),
  event_date date not null,
  start_time time,                                         -- optional
  description text not null default '' check (char_length(description) <= 2000),
  created_at timestamptz not null default now()
);
create index if not exists events_by_date on public.events (event_date);
-- When the event ends (optional; earlier than the start means it runs past midnight), where it is, and an optional
-- map link (e.g. a Google Maps share link). Without a link the website searches Google Maps for the location.
-- The description can be formatted (font, size, colour…), stored as cleaned HTML, so it may be longer than the
-- text alone: up to 20000 characters (the first version allowed 2000).
alter table public.events drop constraint if exists events_description_check;
alter table public.events drop constraint if exists events_description_length;
alter table public.events add constraint events_description_length check (char_length(description) <= 20000);
alter table public.events add column if not exists end_time time;
alter table public.events add column if not exists location text not null default '' check (char_length(location) <= 200);
alter table public.events add column if not exists map_url text not null default ''
  check (map_url = '' or (char_length(map_url) <= 500 and map_url ~* '^https://'));
-- People coming without signing up (e.g. friends someone brings along). Admins set it; it is added to the headcount.
alter table public.events add column if not exists extra_people integer not null default 0 check (extra_people between 0 and 200);
-- An admin can mark an event as cancelled (已取消): it stays listed with a "cancelled" tag, and sign-ups are closed.
alter table public.events add column if not exists cancelled boolean not null default false;

create table if not exists public.event_tables (
  id bigint generated always as identity primary key,
  event_id bigint not null references public.events (id) on delete cascade,
  game_id text check (game_id is null or char_length(game_id) <= 100),  -- the game's "id" in data/games.json; null = typed in
  game_name text not null check (char_length(trim(game_name)) between 1 and 80),
  on_site boolean not null default true,                   -- the game is at the venue (false: someone has to bring it)
  max_players integer check (max_players is null or max_players between 1 and 30),  -- null = no limit
  note text not null default '' check (char_length(note) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists event_tables_by_event on public.event_tables (event_id);
-- When the game starts (几点开), optional.
alter table public.event_tables add column if not exists start_time time;
-- Who opened the table: their browser's secret (never readable from the website) and their sign-up. Only that browser
-- or an admin can delete the table. Tables opened before this was added have no host_token: only admins can delete them.
alter table public.event_tables add column if not exists host_token text;
alter table public.event_tables add column if not exists host_player bigint;
-- An empty table an admin opened for anyone to join (e.g. a table for newcomers): it stays when everyone has left,
-- the first person to join becomes its host, and only admins can delete it.
alter table public.event_tables add column if not exists keep_open boolean not null default false;

create table if not exists public.event_players (
  id bigint generated always as identity primary key,
  table_id bigint not null references public.event_tables (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 30),
  joined_at timestamptz not null default now(),
  token text not null check (char_length(token) between 16 and 100)  -- the browser's secret; never readable from the website
);
create index if not exists event_players_by_table on public.event_players (table_id);
create unique index if not exists event_players_one_name on public.event_players (table_id, lower(trim(name)));
-- A short note the player adds when signing up (e.g. "I'll be 30 minutes late"), shown under their name to everyone.
alter table public.event_players add column if not exists note text not null default '' check (char_length(note) <= 50);
-- Check-in (报名打卡), set by admins on the day: 'present' (出席), 'absent' (未出席), or null (未打卡). Only admins can
-- read or change it (admin_event_attendance / admin_set_attendance); it isn't granted to visitors.
alter table public.event_players add column if not exists attendance text check (attendance in ('present', 'absent'));
-- Contact for a sign-up made without a player account (手机号 or 微信号, at least one): private. Only the database
-- functions below use it (no grants), and only admins can read it back (event_contacts).
create table if not exists public.event_player_contacts (
  player_id bigint primary key references public.event_players (id) on delete cascade,
  phone text not null default '' check (char_length(phone) <= 30),
  wechat text not null default '' check (char_length(wechat) <= 60)
);
alter table public.event_player_contacts enable row level security;
revoke all on public.event_player_contacts from anon, authenticated;

-- The player account that signed up (when signed in). Lets them leave, or act as host, from any device.
-- Never readable from the website.
alter table public.event_players add column if not exists user_id uuid references auth.users (id) on delete set null;
create index if not exists event_players_by_user on public.event_players (user_id) where user_id is not null;

-- Tables opened before the host was recorded: the first person who joined is the host.
update public.event_tables t
set host_player = p.id, host_token = p.token
from (select distinct on (table_id) id, table_id, token from public.event_players order by table_id, joined_at, id) p
where p.table_id = t.id and t.host_player is null;

-- When the host leaves (or an admin removes them), the next person by joining order becomes the host, and so on.
create or replace function public.pass_event_table_host()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  nxt record;
begin
  if exists (select 1 from public.event_tables where id = old.table_id and host_player = old.id) then
    select id, token into nxt from public.event_players where table_id = old.table_id order by joined_at, id limit 1;
    update public.event_tables set host_player = nxt.id, host_token = nxt.token where id = old.table_id;  -- null when empty
  end if;
  return old;
end;
$$;
drop trigger if exists event_players_pass_host on public.event_players;
create trigger event_players_pass_host after delete on public.event_players
  for each row execute function public.pass_event_table_host();

-- Checks shared by the sign-up functions: the event exists and is not over (one day of slack for time zones),
-- and at most 60 sign-ups a minute across the site.
create or replace function public.event_signup_guard(p_event bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  d date;
  c boolean;
begin
  select event_date, cancelled into d, c from public.events where id = p_event;
  if d is null then
    raise exception 'event not found' using errcode = 'HVE01';
  end if;
  if c then
    raise exception 'this event was cancelled' using errcode = 'HVE01';
  end if;
  if d < current_date - 1 then
    raise exception 'this event is over' using errcode = 'HVE01';
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-event-signups'));
  if (select count(*) from public.event_players where joined_at > now() - interval '1 minute') >= 60 then
    raise exception 'Too many sign-ups just now, try again in a minute' using errcode = 'HVE04';
  end if;
end;
$$;

-- Every sign-up needs a way to reach the person: a phone number or a WeChat ID (at least one). A player account
-- uses the contact saved on the account (profile_contacts); without one, or without an account, it must come with
-- the sign-up and is kept in event_player_contacts. Admins signing up other players may leave it out.
create or replace function public.event_contact_guard(p_player bigint, p_phone text, p_wechat text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ph text := left(trim(coalesce(p_phone, '')), 30);
  wx text := left(trim(coalesce(p_wechat, '')), 60);
begin
  if ph <> '' or wx <> '' then
    insert into public.event_player_contacts (player_id, phone, wechat) values (p_player, ph, wx)
    on conflict (player_id) do update set phone = excluded.phone, wechat = excluded.wechat;
    return;
  end if;
  if public.is_admin() then
    return;
  end if;
  if auth.uid() is not null and exists (
    select 1 from public.profile_contacts where user_id = auth.uid() and (phone <> '' or wechat <> '')) then
    return;
  end if;
  raise exception 'please give a phone number or WeChat ID' using errcode = 'HVE11';
end;
$$;
revoke execute on function public.event_contact_guard(bigint, text, text) from public, anon, authenticated;

-- Opens a table and seats the person who opened it. Returns { "table_id": …, "player_id": … }.
-- (The older version without a start time is removed so the website can't call it.)
-- p_user: admins only, the player account the sign-up is for (see event_signup_user).
-- p_seat false: admins only, open an empty table for anyone to join (keep_open); nobody is seated, player_id is null.
drop function if exists public.open_event_table(bigint, text, text, boolean, integer, text, text, text);
drop function if exists public.open_event_table(bigint, text, text, boolean, integer, text, text, text, time);
drop function if exists public.open_event_table(bigint, text, text, boolean, integer, text, text, text, time, uuid);
drop function if exists public.open_event_table(bigint, text, text, boolean, integer, text, text, text, time, uuid, boolean);
drop function if exists public.open_event_table(bigint, text, text, boolean, integer, text, text, text, time, uuid, boolean, text, text);
-- p_phone / p_wechat: the sign-up's contact (see event_contact_guard). p_player_note: the player's own note (公开).
create or replace function public.open_event_table(p_event bigint, p_game_id text, p_game_name text, p_on_site boolean,
  p_max_players integer, p_note text, p_name text, p_token text, p_start_time time default null, p_user uuid default null,
  p_seat boolean default true, p_phone text default null, p_wechat text default null, p_player_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t bigint;
  p bigint;
begin
  perform public.event_signup_guard(p_event);
  if not coalesce(p_seat, true) and not public.is_admin() then
    raise exception 'only admins can open an empty table' using errcode = '42501';
  end if;
  if coalesce(p_seat, true) then
    perform public.event_name_guard(p_name);
  end if;
  if (select count(*) from public.event_tables where event_id = p_event) >= 100 then
    raise exception 'too many tables at this event' using errcode = 'HVE05';
  end if;
  if p_token is null or char_length(p_token) not between 16 and 100 then
    raise exception 'missing browser secret' using errcode = 'HVE05';
  end if;
  insert into public.event_tables (event_id, game_id, game_name, on_site, max_players, note, start_time, host_token, keep_open)
  values (p_event, nullif(trim(p_game_id), ''), trim(p_game_name), coalesce(p_on_site, false), p_max_players,
          coalesce(trim(p_note), ''), p_start_time, case when coalesce(p_seat, true) then p_token end, not coalesce(p_seat, true))
  returning id into t;
  if not coalesce(p_seat, true) then
    return jsonb_build_object('table_id', t, 'player_id', null);  -- empty: the first to join becomes the host
  end if;
  insert into public.event_players (table_id, name, token, user_id, note)
  values (t, trim(p_name), p_token, public.event_signup_user(p_name, p_user), left(trim(coalesce(p_player_note, '')), 50))
  returning id into p;
  perform public.event_contact_guard(p, p_phone, p_wechat);
  update public.event_tables set host_player = p where id = t;
  return jsonb_build_object('table_id', t, 'player_id', p);
end;
$$;

-- Joins a table. Returns the new player id. p_user: admins only, the player account the sign-up is for.
drop function if exists public.join_event_table(bigint, text, text);
drop function if exists public.join_event_table(bigint, text, text, uuid);
drop function if exists public.join_event_table(bigint, text, text, uuid, text, text);
create or replace function public.join_event_table(p_table bigint, p_name text, p_token text, p_user uuid default null,
  p_phone text default null, p_wechat text default null, p_player_note text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev bigint;
  cap integer;
  p bigint;
  u uuid;
begin
  select event_id, max_players into ev, cap from public.event_tables where id = p_table for update;
  if ev is null then
    raise exception 'table not found' using errcode = 'HVE01';
  end if;
  perform public.event_signup_guard(ev);
  perform public.event_name_guard(p_name);
  if cap is not null and (select count(*) from public.event_players where table_id = p_table) >= cap then
    raise exception 'this table is full' using errcode = 'HVE02';
  end if;
  if exists (select 1 from public.event_players where table_id = p_table and lower(trim(name)) = lower(trim(p_name))) then
    raise exception 'someone with this name already joined' using errcode = 'HVE03';
  end if;
  u := public.event_signup_user(p_name, p_user);
  if u is not null and exists (select 1 from public.event_players where table_id = p_table and user_id = u) then
    raise exception 'this account already joined this table' using errcode = 'HVE07';
  end if;
  insert into public.event_players (table_id, name, token, user_id, note)
  values (p_table, trim(p_name), p_token, u, left(trim(coalesce(p_player_note, '')), 50)) returning id into p;
  perform public.event_contact_guard(p, p_phone, p_wechat);
  -- An empty table (an admin's open table, or everyone left it): the first to join becomes its host.
  update public.event_tables set host_player = p, host_token = p_token where id = p_table and host_player is null;
  return p;
end;
$$;

-- Leaves a table (only with the secret used to join). Returns true if it worked. A host who leaves can hand the table
-- to another player there (p_next); otherwise the next person by joining order becomes the host (trigger above), so
-- the last one to leave is always the host, and then the table is removed.
drop function if exists public.leave_event_table(bigint, text);
create or replace function public.leave_event_table(p_player bigint, p_token text, p_next bigint default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  t bigint;
  nxt record;
begin
  -- The browser's secret, or the signed-in account that signed up.
  select table_id into t from public.event_players
  where id = p_player and (token = p_token or (user_id is not null and user_id = auth.uid()))
  for update;
  if t is null then
    return false;
  end if;
  -- The host chose who takes over: hand it over first, so the trigger leaves it alone.
  if p_next is not null and p_next <> p_player
     and exists (select 1 from public.event_tables where id = t and host_player = p_player) then
    select id, token into nxt from public.event_players where id = p_next and table_id = t;
    if nxt.id is not null then
      update public.event_tables set host_player = nxt.id, host_token = nxt.token where id = t;
    end if;
  end if;
  delete from public.event_players where id = p_player;
  delete from public.event_tables
  where id = t and not keep_open and not exists (select 1 from public.event_players where table_id = t);
  return true;
end;
$$;

-- Changes a sign-up's own note (shown under the name): with the browser's secret, the signed-in account that signed
-- up, or as an admin. Not after the event is over (one day of slack), except for admins. Returns true if it worked.
create or replace function public.set_event_player_note(p_player bigint, p_token text, p_note text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  d date;
begin
  select e.event_date into d
  from public.event_players p
  join public.event_tables t on t.id = p.table_id
  join public.events e on e.id = t.event_id
  where p.id = p_player
    and (p.token = p_token or (p.user_id is not null and p.user_id = auth.uid()) or public.is_admin());
  if d is null then
    return false;
  end if;
  if d < current_date - 1 and not public.is_admin() then
    raise exception 'this event is over' using errcode = 'HVE01';
  end if;
  update public.event_players set note = left(trim(coalesce(p_note, '')), 50) where id = p_player;
  return true;
end;
$$;
revoke execute on function public.set_event_player_note(bigint, text, text) from public;
grant execute on function public.set_event_player_note(bigint, text, text) to anon, authenticated;

-- Admins only: the check-in of each of an event's sign-ups (those marked; the rest are 未打卡).
create or replace function public.admin_event_attendance(p_event bigint)
returns table (player_id bigint, attendance text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.attendance
  from public.event_players p join public.event_tables t on t.id = p.table_id
  where public.is_admin() and t.event_id = p_event and p.attendance is not null;
$$;
revoke execute on function public.admin_event_attendance(bigint) from public, anon;
grant execute on function public.admin_event_attendance(bigint) to authenticated;

-- Admins only: marks a sign-up 'present' or 'absent', or back to not checked in (null or '').
create or replace function public.admin_set_attendance(p_player bigint, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  update public.event_players set attendance = nullif(p_status, '') where id = p_player;
end;
$$;
revoke execute on function public.admin_set_attendance(bigint, text) from public, anon;
grant execute on function public.admin_set_attendance(bigint, text) to authenticated;

-- True when the caller is a table's current host: by the host's browser secret, or by the account they signed up with.
create or replace function public.is_event_table_host(p_table bigint, p_host_token text, p_host_player bigint, p_token text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (p_token is not null and char_length(p_token) >= 16 and p_host_token = p_token)
      or (auth.uid() is not null and exists (
            select 1 from public.event_players where id = p_host_player and table_id = p_table and user_id = auth.uid()));
$$;

-- Changes a table's start time (null clears it); only the current host's browser (admins change tables directly).
-- Returns true if it worked, false if this browser isn't the host.
-- p_note: the table's note too (up to 200 characters); null leaves it as it is (older pages only send the time).
-- p_set_max: also change the max players to p_max_players (null = no limit); it can't go below the players already
-- seated (HVE13). Older pages don't send it, and the limit stays as it is.
drop function if exists public.set_event_table_time(bigint, text, time);
drop function if exists public.set_event_table_time(bigint, text, time, text);
create or replace function public.set_event_table_time(p_table bigint, p_token text, p_start_time time, p_note text default null,
  p_max_players integer default null, p_set_max boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  tb record;
begin
  if p_note is not null and char_length(trim(p_note)) > 200 then
    raise exception 'note too long' using errcode = 'HVE05';
  end if;
  select id, host_token, host_player into tb from public.event_tables where id = p_table for update;
  if tb.id is null or not public.is_event_table_host(tb.id, tb.host_token, tb.host_player, p_token) then
    return false;
  end if;
  if coalesce(p_set_max, false) and p_max_players is not null then
    if p_max_players not between 1 and 30 then
      raise exception 'max players must be 1-30' using errcode = 'HVE13';
    end if;
    if (select count(*) from public.event_players where table_id = tb.id) > p_max_players then
      raise exception 'more players are seated than the new limit' using errcode = 'HVE13';
    end if;
  end if;
  update public.event_tables
  set start_time = p_start_time, note = coalesce(trim(p_note), note),
      max_players = case when coalesce(p_set_max, false) then p_max_players else max_players end
  where id = tb.id;
  return true;
end;
$$;

-- Deletes a table; only its current host (admins delete tables directly), and only while nobody else has joined it
-- (with other players there, the host can leave instead and hand the table over).
-- Returns true if it worked, false if the caller isn't the host; raises HVE08 if other players are still there.
create or replace function public.delete_event_table(p_table bigint, p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  tb record;
begin
  select id, host_token, host_player, keep_open into tb from public.event_tables where id = p_table for update;
  if tb.id is null or not public.is_event_table_host(tb.id, tb.host_token, tb.host_player, p_token) then
    return false;
  end if;
  if tb.keep_open then
    raise exception 'an admin opened this table; only admins can delete it' using errcode = 'HVE11';
  end if;
  if exists (select 1 from public.event_players where table_id = tb.id and id <> tb.host_player) then
    raise exception 'other players are still at this table' using errcode = 'HVE08';
  end if;
  delete from public.event_tables where id = tb.id;
  return true;
end;
$$;

-- Admins make another player at a table its host (开桌人). Returns true if it worked, false if that player isn't
-- at the table. The host's browser secret moves with it, so the new host can manage the table from their device.
create or replace function public.set_event_table_host(p_table bigint, p_player bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  t bigint;
begin
  if not public.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  update public.event_tables et set host_player = p.id, host_token = p.token
  from public.event_players p
  where et.id = p_table and p.id = p_player and p.table_id = p_table
  returning et.id into t;
  return t is not null;
end;
$$;

alter table public.events enable row level security;
alter table public.event_tables enable row level security;
alter table public.event_players enable row level security;
drop policy if exists "Anyone can view events" on public.events;
create policy "Anyone can view events" on public.events for select using (true);
drop policy if exists "Admins can add events" on public.events;
create policy "Admins can add events" on public.events for insert to authenticated with check (public.is_admin());
drop policy if exists "Admins can change events" on public.events;
create policy "Admins can change events" on public.events
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete events" on public.events;
create policy "Admins can delete events" on public.events for delete to authenticated using (public.is_admin());
drop policy if exists "Anyone can view event tables" on public.event_tables;
create policy "Anyone can view event tables" on public.event_tables for select using (true);
drop policy if exists "Admins can change event tables" on public.event_tables;
create policy "Admins can change event tables" on public.event_tables
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete event tables" on public.event_tables;
create policy "Admins can delete event tables" on public.event_tables for delete to authenticated using (public.is_admin());
drop policy if exists "Anyone can view event players" on public.event_players;
create policy "Anyone can view event players" on public.event_players for select using (true);
drop policy if exists "Admins can remove event players" on public.event_players;
create policy "Admins can remove event players" on public.event_players for delete to authenticated using (public.is_admin());

-- Visitors open and join tables only through the functions above (no direct inserts).
grant select on public.events to anon, authenticated;
-- Every column except host_token (an older version of this file granted the whole table, so take that back first).
revoke select on public.event_tables from anon, authenticated;
grant select (id, event_id, game_id, game_name, on_site, max_players, note, created_at, start_time, host_player)
  on public.event_tables to anon, authenticated;
grant select (id, table_id, name, joined_at, note) on public.event_players to anon, authenticated;  -- not the token
grant insert (title, event_date, start_time, end_time, location, map_url, description, extra_people, cancelled) on public.events to authenticated;
grant update (title, event_date, start_time, end_time, location, map_url, description, extra_people, cancelled) on public.events to authenticated;
grant delete on public.events to authenticated;
grant update (game_name, on_site, max_players, note, start_time) on public.event_tables to authenticated;  -- admins only (policy)
grant delete on public.event_tables, public.event_players to authenticated;
revoke execute on function public.event_signup_guard(bigint) from public, anon, authenticated;
revoke execute on function public.open_event_table(bigint, text, text, boolean, integer, text, text, text, time, uuid, boolean, text, text, text) from public;
revoke execute on function public.join_event_table(bigint, text, text, uuid, text, text, text) from public;
revoke execute on function public.leave_event_table(bigint, text, bigint) from public;
revoke execute on function public.delete_event_table(bigint, text) from public;
revoke execute on function public.set_event_table_time(bigint, text, time, text, integer, boolean) from public;
grant execute on function public.set_event_table_time(bigint, text, time, text, integer, boolean) to anon, authenticated;
revoke execute on function public.is_event_table_host(bigint, text, bigint, text) from public, anon, authenticated;
grant execute on function public.open_event_table(bigint, text, text, boolean, integer, text, text, text, time, uuid, boolean, text, text, text) to anon, authenticated;
grant execute on function public.join_event_table(bigint, text, text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.leave_event_table(bigint, text, bigint) to anon, authenticated;
grant execute on function public.delete_event_table(bigint, text) to anon, authenticated;
revoke execute on function public.set_event_table_host(bigint, bigint) from public, anon;
grant execute on function public.set_event_table_host(bigint, bigint) to authenticated;  -- checks is_admin() itself

-- ---------------------------------------------------------------------------------------------------------------
-- Games played at an event table (对局). On the day of the event the table's host (开桌人) or an admin starts a game:
-- it is saved straight away as a game record (game_scores) with the players they picked from the table (everyone by
-- default) and no scores yet ("pending"). Then the host, an admin, or any player in that game who has an account (signed
-- up with it, or the name is one of their profile names) fills in the scores, and can correct them for 7 days after the
-- event. The host can start more games at the same table, with other players, and can add people who didn't sign up
-- (if there are seats left). Only games from the catalogue can be recorded (a record belongs to a game in data/games.json).
alter table public.game_scores add column if not exists pending boolean not null default false;  -- started, no scores yet
grant update (pending) on public.game_scores to authenticated;  -- admins only (policy): fixing a record clears it

create table if not exists public.event_games (
  id bigint generated always as identity primary key,
  table_id bigint not null references public.event_tables (id) on delete cascade,
  score_id bigint not null unique references public.game_scores (id) on delete cascade,  -- the record stays if the table goes
  started_at timestamptz not null default now()
);
create index if not exists event_games_by_table on public.event_games (table_id);
alter table public.event_games enable row level security;
drop policy if exists "Anyone can view event games" on public.event_games;
create policy "Anyone can view event games" on public.event_games for select using (true);
grant select (id, table_id, score_id, started_at) on public.event_games to anon, authenticated;

-- True when the caller may fill in a game's scores: an admin, the table's host, or a signed-in player in that game
-- (p_players: the record's players), matched by the account they signed up at the table with, or their profile names.
create or replace function public.can_score_event_game(p_table bigint, p_host_token text, p_host_player bigint, p_token text, p_players jsonb)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or public.is_event_table_host(p_table, p_host_token, p_host_player, p_token)
      or (auth.uid() is not null and exists (
            select 1 from jsonb_array_elements(p_players) pl
            where lower(trim(pl ->> 'name')) in (
              select lower(trim(p.name)) from public.event_players p where p.table_id = p_table and p.user_id = auth.uid()
              union all
              select lower(trim(n)) from public.profiles pr, unnest(array_append(pr.aliases, pr.name)) n where pr.user_id = auth.uid())));
$$;

-- Starts a game at a table: the host or an admin, on the day of the event (one day of slack for time zones).
-- p_players: the sign-ups who play (null = everyone at the table). p_record_game: the game the record is saved under,
-- when it isn't the table's own (an expansion or another edition is recorded under its base game). Returns the
-- new record's id.
drop function if exists public.start_event_game(bigint, text, bigint[]);
create or replace function public.start_event_game(p_table bigint, p_token text, p_players bigint[] default null,
  p_record_game text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  tb record;
  names jsonb;
  n integer;
  s bigint;
begin
  select t.id, t.game_id, t.host_token, t.host_player, e.event_date into tb
  from public.event_tables t join public.events e on e.id = t.event_id
  where t.id = p_table for update of t;
  if tb.id is null then
    raise exception 'table not found' using errcode = 'HVE01';
  end if;
  if not (public.is_admin() or public.is_event_table_host(tb.id, tb.host_token, tb.host_player, p_token)) then
    raise exception 'only the host can start a game' using errcode = 'HVG01';
  end if;
  if tb.event_date not between current_date - 1 and current_date + 1 then
    raise exception 'games are started on the day of the event' using errcode = 'HVG02';
  end if;
  if tb.game_id is null then
    raise exception 'only games from the catalogue can be recorded' using errcode = 'HVG03';
  end if;
  if (select count(*) from public.event_games where table_id = tb.id) >= 30 then
    raise exception 'too many games at this table' using errcode = 'HVG04';
  end if;
  select jsonb_agg(jsonb_build_object('name', p.name, 'total', 0) order by p.joined_at, p.id), count(*) into names, n
  from public.event_players p
  where p.table_id = tb.id and (p_players is null or p.id = any (p_players));
  if coalesce(n, 0) = 0 then
    raise exception 'pick at least one player' using errcode = 'HVG05';
  end if;
  insert into public.game_scores (game_id, played_on, players, rounds, winner, top_score, round_count, pending)
  values (case when p_record_game ~ '^[a-z0-9-]{1,100}$' then p_record_game else tb.game_id end,
          tb.event_date, names, '[]', '—', 0, 0, true)
  returning id into s;
  insert into public.event_games (table_id, score_id) values (tb.id, s);
  return s;
end;
$$;

-- Fills in (or corrects) a game's result: p_totals is one whole number per player, in the record's order: their score,
-- or 1 (won) / 0 for games without scores. p_details says how the game is won: { "mode": "low" | "win" | "teams" |
-- "coop", "winTeam": side, "won": true/false, "score": team score } (null or no mode = highest score wins);
-- p_teams: each player's side (mode "teams"). p_fields: optional choices per player, one small object each, e.g.
-- { "role": "merlin" } (阿瓦隆's 身份); "" takes a choice away. Works out the winner. Returns false if the caller may not
-- (see can_score_event_game).
drop function if exists public.set_event_game_scores(bigint, text, jsonb);
drop function if exists public.set_event_game_scores(bigint, text, jsonb, jsonb, jsonb);
create or replace function public.set_event_game_scores(p_score bigint, p_token text, p_totals jsonb,
  p_teams jsonb default null, p_details jsonb default null, p_fields jsonb default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  g record;
  outp jsonb := '[]';
  v jsonb;
  pl jsonb;
  tm text;
  fx jsonb;
  fk text;
  fv jsonb;
  top integer;
  win text;
  mode text := coalesce(p_details ->> 'mode', 'high');
  det jsonb := '{}';
begin
  if p_details is not null and (jsonb_typeof(p_details) <> 'object' or pg_column_size(p_details) > 2000) then
    raise exception 'details must be a small object' using errcode = 'HVG07';
  end if;
  if mode not in ('high', 'low', 'win', 'teams', 'coop') then
    raise exception 'unknown scoring method' using errcode = 'HVG07';
  end if;
  if mode = 'teams' and (jsonb_typeof(p_teams) is distinct from 'array' or jsonb_typeof(p_details -> 'winTeam') is distinct from 'string'
                         or char_length(p_details ->> 'winTeam') not between 1 and 40) then
    raise exception 'pick each side and the winning side' using errcode = 'HVG07';
  end if;
  if mode = 'coop' and (jsonb_typeof(p_details -> 'won') is distinct from 'boolean'
       or (p_details ? 'score' and (jsonb_typeof(p_details -> 'score') <> 'number'
           or (p_details ->> 'score')::numeric not between -9999 and 9999))) then
    raise exception 'pick the result' using errcode = 'HVG07';
  end if;
  select s.id, s.players, t.id as table_id, t.host_token, t.host_player, e.event_date into g
  from public.event_games eg
  join public.game_scores s on s.id = eg.score_id
  join public.event_tables t on t.id = eg.table_id
  join public.events e on e.id = t.event_id
  where eg.score_id = p_score
  for update of s;
  if g.id is null or not public.can_score_event_game(g.table_id, g.host_token, g.host_player, p_token, g.players) then
    return false;
  end if;
  if not public.is_admin() and g.event_date < current_date - 7 then
    raise exception 'scores can be changed for 7 days after the event' using errcode = 'HVG06';
  end if;
  if jsonb_typeof(p_totals) is distinct from 'array' or jsonb_array_length(p_totals) <> jsonb_array_length(g.players) then
    raise exception 'one score per player' using errcode = 'HVG07';
  end if;
  for i in 0 .. jsonb_array_length(g.players) - 1 loop
    v := p_totals -> i;
    if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric)
       or (v #>> '{}')::numeric not between -9999 and 9999
       or (mode in ('win', 'teams', 'coop') and (v #>> '{}')::numeric not in (0, 1)) then
      raise exception 'scores are whole numbers from -9999 to 9999 (1 or 0 without scores)' using errcode = 'HVG07';
    end if;
    pl := jsonb_set(g.players -> i, '{total}', to_jsonb((v #>> '{}')::integer)) - 'team';
    if mode = 'teams' then
      tm := p_teams ->> i;
      if tm is null or char_length(tm) not between 1 and 40 then
        raise exception 'pick a side for every player' using errcode = 'HVG07';
      end if;
      pl := pl || jsonb_build_object('team', tm);
    end if;
    if p_fields is not null then
      fx := p_fields -> i;
      if fx is not null and jsonb_typeof(fx) <> 'null' then
        if jsonb_typeof(fx) <> 'object' or pg_column_size(fx) > 400 then
          raise exception 'player choices must be small objects' using errcode = 'HVG07';
        end if;
        for fk, fv in select key, value from jsonb_each(fx) loop
          if fk in ('name', 'total', 'team') or char_length(fk) not between 1 and 20 or jsonb_typeof(fv) <> 'string'
             or char_length(fv #>> '{}') > 40 then
            raise exception 'player choices are short texts' using errcode = 'HVG07';
          end if;
          pl := case when (fv #>> '{}') = '' then pl - fk else pl || jsonb_build_object(fk, fv) end;
        end loop;
      end if;
    end if;
    outp := outp || jsonb_build_array(pl);
  end loop;
  if mode = 'coop' and (select count(distinct x ->> 'total') from jsonb_array_elements(outp) x) > 1 then
    raise exception 'a co-op game is won or lost by everyone' using errcode = 'HVG07';
  end if;
  select case mode when 'low' then min((x ->> 'total')::integer) when 'high' then max((x ->> 'total')::integer) else 1 end
  into top from jsonb_array_elements(outp) x;
  select string_agg(x ->> 'name', '、' order by o) into win
  from jsonb_array_elements(outp) with ordinality a (x, o) where (x ->> 'total')::integer = top;
  if mode <> 'high' then
    det := jsonb_strip_nulls(jsonb_build_object('mode', mode,
      'winTeam', case when mode = 'teams' then p_details -> 'winTeam' end,
      'won', case when mode = 'coop' then p_details -> 'won' end,
      'score', case when mode = 'coop' then p_details -> 'score' end));
  end if;
  update public.game_scores
  set players = outp, top_score = top, winner = left(coalesce(win, '—'), 400), details = det, pending = false
  where id = g.id;
  return true;
end;
$$;

-- Cancels a game started by mistake: the host or an admin, only while no scores are in. Deletes its record.
-- Returns false if it isn't possible (not the host, scores already in, or already gone).
create or replace function public.cancel_event_game(p_score bigint, p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  s bigint;
begin
  delete from public.game_scores gs
  using public.event_games eg, public.event_tables t
  where gs.id = p_score and gs.pending and eg.score_id = gs.id and t.id = eg.table_id
    and (public.is_admin() or public.is_event_table_host(t.id, t.host_token, t.host_player, p_token))
  returning gs.id into s;
  return s is not null;
end;
$$;

-- The host or an admin adds someone who didn't sign up (by name) to the table, if there's a seat left. With p_score,
-- they also join that game, if its scores aren't in yet. Returns the new player id. The added person has no browser
-- secret of their own: the host or an admin takes them off again.
create or replace function public.add_event_table_player(p_table bigint, p_token text, p_name text, p_score bigint default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  tb record;
  p bigint;
begin
  select id, event_id, max_players, host_token, host_player into tb from public.event_tables where id = p_table for update;
  if tb.id is null then
    raise exception 'table not found' using errcode = 'HVE01';
  end if;
  if not (public.is_admin() or public.is_event_table_host(tb.id, tb.host_token, tb.host_player, p_token)) then
    raise exception 'only the host can add players' using errcode = 'HVG01';
  end if;
  perform public.event_signup_guard(tb.event_id);
  if tb.max_players is not null and (select count(*) from public.event_players where table_id = tb.id) >= tb.max_players then
    raise exception 'this table is full' using errcode = 'HVE02';
  end if;
  if exists (select 1 from public.event_players where table_id = tb.id and lower(trim(name)) = lower(trim(p_name))) then
    raise exception 'someone with this name already joined' using errcode = 'HVE03';
  end if;
  -- A name that belongs to exactly one player account is linked to it (see player_account_names).
  insert into public.event_players (table_id, name, token, user_id)
  values (tb.id, trim(p_name), replace(gen_random_uuid()::text, '-', ''),
          (select n.user_id from public.player_account_names() n where n.k = lower(trim(p_name))))
  returning id into p;
  if p_score is not null then
    update public.game_scores gs
    set players = gs.players || jsonb_build_array(jsonb_build_object('name', trim(p_name), 'total', 0))
    from public.event_games eg
    where gs.id = p_score and gs.pending and eg.score_id = gs.id and eg.table_id = tb.id
      and jsonb_array_length(gs.players) < 30
      and not exists (select 1 from jsonb_array_elements(gs.players) x where lower(trim(x ->> 'name')) = lower(trim(p_name)));
  end if;
  return p;
end;
$$;

revoke execute on function public.can_score_event_game(bigint, text, bigint, text, jsonb) from public, anon, authenticated;
revoke execute on function public.start_event_game(bigint, text, bigint[], text) from public;
revoke execute on function public.set_event_game_scores(bigint, text, jsonb, jsonb, jsonb, jsonb) from public;
revoke execute on function public.cancel_event_game(bigint, text) from public;
revoke execute on function public.add_event_table_player(bigint, text, text, bigint) from public;
grant execute on function public.start_event_game(bigint, text, bigint[], text) to anon, authenticated;
grant execute on function public.set_event_game_scores(bigint, text, jsonb, jsonb, jsonb, jsonb) to anon, authenticated;
grant execute on function public.cancel_event_game(bigint, text) to anon, authenticated;
grant execute on function public.add_event_table_player(bigint, text, text, bigint) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Event wishes (期望活动): signed-in players can suggest an event they'd like (their name, the event's name, a short description).
-- Everyone can see them. The person who suggested one can change or delete it (from the same browser, or signed in
-- with the same account); admins adopt (已采纳) or decline (未采纳) it, or delete it. Suggesting doesn't mean it will
-- be held. Anyone can add a "我也想参加 +1" vote, once per browser / account.
create table if not exists public.event_wishes (
  id bigint generated always as identity primary key,
  name text not null check (char_length(trim(name)) between 1 and 30),
  title text not null check (char_length(trim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 1000),
  status text not null default 'open',
  created_at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete set null  -- the account that suggested it; never readable
);
-- 'open' (待定), 'watching' (关注中: an admin has seen it and is considering it, not decided yet), 'adopted' (已采纳)
-- or 'rejected' (未采纳), or 'ongoing' (进行中: it's already happening, so there's nothing to adopt or decline).
-- (The first version had no 'rejected'; 'watching' and 'ongoing' came later.)
-- The name is optional: an empty name means the wish was suggested anonymously (匿名).
alter table public.event_wishes drop constraint if exists event_wishes_name_check;
alter table public.event_wishes add constraint event_wishes_name_check check (char_length(trim(name)) <= 30);
alter table public.event_wishes drop constraint if exists event_wishes_status_check;
alter table public.event_wishes add constraint event_wishes_status_check check (status in ('open', 'watching', 'adopted', 'rejected', 'ongoing'));
-- The suggesting browser's secret (like event sign-ups); never readable. Lets them change or delete it.
alter table public.event_wishes add column if not exists token text;
-- How many "+1" votes it has (kept up to date by toggle_event_wish_vote).
alter table public.event_wishes add column if not exists votes integer not null default 0;
create index if not exists event_wishes_by_date on public.event_wishes (created_at desc);
-- The event an adopted wish became (关联活动): set by admins in the event form. A linked wish leaves the home page and
-- the main wish list, and shows under 已采纳 with a link to the event. Deleting the event unlinks it.
alter table public.event_wishes add column if not exists event_id bigint references public.events (id) on delete set null;
create index if not exists event_wishes_by_event on public.event_wishes (event_id);
-- The admins' note when adopting or declining (shown in red under the wish).
alter table public.event_wishes add column if not exists admin_note text not null default '' check (char_length(admin_note) <= 300);

-- One "+1" per browser secret, and one per signed-in account. Never readable from the website.
create table if not exists public.event_wish_votes (
  id bigint generated always as identity primary key,
  wish_id bigint not null references public.event_wishes (id) on delete cascade,
  token text not null check (char_length(token) between 16 and 100),
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists event_wish_votes_one_per_browser on public.event_wish_votes (wish_id, token);
create unique index if not exists event_wish_votes_one_per_account on public.event_wish_votes (wish_id, user_id) where user_id is not null;
alter table public.event_wish_votes enable row level security;  -- no policies, no grants: only the functions below use it
revoke all on public.event_wish_votes from anon, authenticated;

-- Adds a wish (plain text; the name may be empty for an anonymous wish). At most 20 a minute across the site. Returns the new id.
-- (The first version had no browser secret; it is removed so the website can't call it.)
drop function if exists public.add_event_wish(text, text, text);
create or replace function public.add_event_wish(p_name text, p_title text, p_description text, p_token text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  w bigint;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'HVW05';  -- only player accounts can suggest and vote
  end if;
  if p_token is null or char_length(p_token) not between 16 and 100 then
    raise exception 'missing browser secret' using errcode = 'HVW03';
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-event-wishes'));
  if (select count(*) from public.event_wishes where created_at > now() - interval '1 minute') >= 20 then
    raise exception 'Too many suggestions just now, try again in a minute' using errcode = 'HVW01';
  end if;
  insert into public.event_wishes (name, title, description, token, user_id)
  values (trim(coalesce(p_name, '')), trim(p_title), trim(coalesce(p_description, '')), p_token, auth.uid())
  returning id into w;
  return w;
end;
$$;

-- True when the caller suggested this wish: same browser secret, or the same signed-in account.
create or replace function public.is_event_wish_owner(p_token_saved text, p_user_saved uuid, p_token text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select (p_token is not null and char_length(p_token) >= 16 and p_token_saved = p_token)
      or (auth.uid() is not null and p_user_saved = auth.uid());
$$;

-- The person who suggested a wish changes it. Returns true if it worked, false if the caller didn't suggest it.
create or replace function public.update_event_wish(p_wish bigint, p_token text, p_name text, p_title text, p_description text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w bigint;
begin
  update public.event_wishes
  set name = trim(coalesce(p_name, '')), title = trim(p_title), description = trim(coalesce(p_description, ''))
  where id = p_wish and status <> 'adopted' and public.is_event_wish_owner(token, user_id, p_token)  -- adopted: locked
  returning id into w;
  return w is not null;
end;
$$;

-- The person who suggested a wish deletes it (admins delete directly). Returns true if it worked.
create or replace function public.delete_event_wish(p_wish bigint, p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w bigint;
begin
  delete from public.event_wishes
  where id = p_wish and status <> 'adopted' and public.is_event_wish_owner(token, user_id, p_token)  -- adopted: locked
  returning id into w;
  return w is not null;
end;
$$;

-- Adds this browser's / account's "+1" to a wish, or takes it back if it's already there.
-- Returns { "voted": true/false, "votes": <new count> }. Declined wishes can't get new votes (HVW02).
-- At most 120 new votes a minute across the site.
create or replace function public.toggle_event_wish_vote(p_wish bigint, p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  st text;
  v bigint;
  n integer;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'HVW05';  -- only player accounts can suggest and vote
  end if;
  if p_token is null or char_length(p_token) not between 16 and 100 then
    raise exception 'missing browser secret' using errcode = 'HVW03';
  end if;
  select status into st from public.event_wishes where id = p_wish for update;
  if st is null then
    raise exception 'wish not found' using errcode = 'HVW04';
  end if;
  select id into v from public.event_wish_votes
  where wish_id = p_wish and (token = p_token or (auth.uid() is not null and user_id = auth.uid()))
  limit 1;
  if v is not null then
    delete from public.event_wish_votes
    where wish_id = p_wish and (token = p_token or (auth.uid() is not null and user_id = auth.uid()));
  else
    if st = 'rejected' then
      raise exception 'this wish was declined' using errcode = 'HVW02';
    end if;
    perform pg_advisory_xact_lock(hashtext('hv-event-wish-votes'));
    if (select count(*) from public.event_wish_votes where created_at > now() - interval '1 minute') >= 120 then
      raise exception 'Too many votes just now, try again in a minute' using errcode = 'HVW01';
    end if;
    insert into public.event_wish_votes (wish_id, token, user_id) values (p_wish, p_token, auth.uid());
  end if;
  select count(*) into n from public.event_wish_votes where wish_id = p_wish;
  update public.event_wishes set votes = n where id = p_wish;
  return jsonb_build_object('voted', v is null, 'votes', n);
end;
$$;

-- Which wishes this browser / account suggested and voted for: { "mine": [ids], "voted": [ids] }.
create or replace function public.my_event_wish_state(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'mine', coalesce((select jsonb_agg(id) from public.event_wishes w
                      where public.is_event_wish_owner(w.token, w.user_id, p_token)), '[]'::jsonb),
    'voted', coalesce((select jsonb_agg(distinct wish_id) from public.event_wish_votes x
                       where (p_token is not null and char_length(p_token) >= 16 and x.token = p_token)
                          or (auth.uid() is not null and x.user_id = auth.uid())), '[]'::jsonb));
$$;

alter table public.event_wishes enable row level security;
drop policy if exists "Anyone can view event wishes" on public.event_wishes;
create policy "Anyone can view event wishes" on public.event_wishes for select using (true);
drop policy if exists "Admins can change event wishes" on public.event_wishes;
create policy "Admins can change event wishes" on public.event_wishes
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete event wishes" on public.event_wishes;
create policy "Admins can delete event wishes" on public.event_wishes for delete to authenticated using (public.is_admin());
revoke all on public.event_wishes from anon, authenticated;
grant select (id, name, title, description, status, votes, created_at, admin_note, event_id) on public.event_wishes to anon, authenticated;  -- not user_id or token
grant update (status, admin_note, event_id) on public.event_wishes to authenticated;  -- admins only (policy)
grant delete on public.event_wishes to authenticated;           -- admins only (policy)
revoke execute on function public.add_event_wish(text, text, text, text) from public;
revoke execute on function public.is_event_wish_owner(text, uuid, text) from public, anon, authenticated;
revoke execute on function public.update_event_wish(bigint, text, text, text, text) from public;
revoke execute on function public.delete_event_wish(bigint, text) from public;
revoke execute on function public.toggle_event_wish_vote(bigint, text) from public;
revoke execute on function public.my_event_wish_state(text) from public;
grant execute on function public.add_event_wish(text, text, text, text) to anon, authenticated;
grant execute on function public.update_event_wish(bigint, text, text, text, text) to anon, authenticated;
grant execute on function public.delete_event_wish(bigint, text) to anon, authenticated;
grant execute on function public.toggle_event_wish_vote(bigint, text) to anon, authenticated;
grant execute on function public.my_event_wish_state(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Polls on event wishes (期望活动投票): an admin asks a question about a wish (e.g. "哪天方便？") with a few options,
-- optionally an "其他" option the player fills in themselves, and single or multiple choice. Signed-in players answer
-- once per poll (and can change or take back their answer while it's open). Everyone sees the counts and the "其他"
-- texts (without names). Admins create, change, close and delete polls.
create or replace function public.event_poll_options_ok(p text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select cardinality(p) between 1 and 12
     and not exists (select 1 from unnest(p) o where o is null or char_length(trim(o)) not between 1 and 80);
$$;

create table if not exists public.event_wish_polls (
  id bigint generated always as identity primary key,
  wish_id bigint not null references public.event_wishes (id) on delete cascade,
  question text not null check (char_length(trim(question)) between 1 and 200),
  options text[] not null check (public.event_poll_options_ok(options)),
  allow_other boolean not null default false,  -- an "其他" choice the player types in
  multi boolean not null default false,        -- more than one choice allowed
  closed boolean not null default false,       -- 已结束: no new answers or changes
  created_at timestamptz not null default now()
);
create index if not exists event_wish_polls_by_wish on public.event_wish_polls (wish_id, id);

-- One answer per account per poll. choices: indexes into the poll's options (0-based); other: the "其他" text
-- (empty when not chosen). Never readable from the website; the functions below use it.
create table if not exists public.event_wish_poll_answers (
  id bigint generated always as identity primary key,
  poll_id bigint not null references public.event_wish_polls (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  choices smallint[] not null default '{}',
  other text not null default '' check (char_length(other) <= 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists event_wish_poll_answers_one on public.event_wish_poll_answers (poll_id, user_id);
alter table public.event_wish_poll_answers enable row level security;  -- no policies, no grants
revoke all on public.event_wish_poll_answers from anon, authenticated;

-- A signed-in player answers a poll, changes their answer, or takes it back (no choices and no "其他" text).
-- Errors: HVW05 not signed in, HVW08 poll not found, HVW06 poll closed, HVW07 answer doesn't fit the poll,
-- HVW01 too many answers just now.
create or replace function public.answer_event_wish_poll(p_poll bigint, p_choices smallint[], p_other text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.event_wish_polls;
  ch smallint[];
  oth text := trim(coalesce(p_other, ''));
  n integer;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'HVW05';
  end if;
  select * into p from public.event_wish_polls where id = p_poll;
  if p.id is null then
    raise exception 'poll not found' using errcode = 'HVW08';
  end if;
  if p.closed then
    raise exception 'this poll is closed' using errcode = 'HVW06';
  end if;
  select coalesce(array_agg(distinct c order by c), '{}') into ch from unnest(coalesce(p_choices, '{}')) c;
  n := cardinality(ch) + (case when oth <> '' then 1 else 0 end);
  if exists (select 1 from unnest(ch) c where c is null or c < 0 or c >= cardinality(p.options))
     or (oth <> '' and not p.allow_other)
     or char_length(oth) > 100
     or (not p.multi and n > 1) then
    raise exception 'answer does not fit the poll' using errcode = 'HVW07';
  end if;
  if n = 0 then
    delete from public.event_wish_poll_answers where poll_id = p_poll and user_id = auth.uid();
    return true;
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-event-wish-poll-answers'));
  if (select count(*) from public.event_wish_poll_answers where updated_at > now() - interval '1 minute') >= 120 then
    raise exception 'Too many answers just now, try again in a minute' using errcode = 'HVW01';
  end if;
  insert into public.event_wish_poll_answers (poll_id, user_id, choices, other)
  values (p_poll, auth.uid(), ch, oth)
  on conflict (poll_id, user_id) do update set choices = excluded.choices, other = excluded.other, updated_at = now();
  return true;
end;
$$;

-- Every poll's results: [{ "poll": id, "voters": n, "counts": [n per option], "other_count": n,
-- "others": ["text", …] (newest first), "mine": { "choices": [..], "other": "" } or null }].
create or replace function public.event_wish_poll_results()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'poll', p.id,
    'voters', (select count(*) from public.event_wish_poll_answers a where a.poll_id = p.id),
    'counts', (select coalesce(jsonb_agg((select count(*) from public.event_wish_poll_answers a
                                          where a.poll_id = p.id and (i - 1)::smallint = any (a.choices)) order by i), '[]'::jsonb)
               from generate_series(1, cardinality(p.options)) i),
    'other_count', (select count(*) from public.event_wish_poll_answers a where a.poll_id = p.id and a.other <> ''),
    'others', (select coalesce(jsonb_agg(a.other order by a.updated_at desc), '[]'::jsonb)
               from public.event_wish_poll_answers a where a.poll_id = p.id and a.other <> ''),
    'mine', (select jsonb_build_object('choices', to_jsonb(a.choices), 'other', a.other)
             from public.event_wish_poll_answers a where a.poll_id = p.id and auth.uid() is not null and a.user_id = auth.uid())
  ) order by p.id), '[]'::jsonb)
  from public.event_wish_polls p;
$$;

alter table public.event_wish_polls enable row level security;
drop policy if exists "Anyone can view event wish polls" on public.event_wish_polls;
create policy "Anyone can view event wish polls" on public.event_wish_polls for select using (true);
drop policy if exists "Admins can add event wish polls" on public.event_wish_polls;
create policy "Admins can add event wish polls" on public.event_wish_polls for insert to authenticated with check (public.is_admin());
drop policy if exists "Admins can change event wish polls" on public.event_wish_polls;
create policy "Admins can change event wish polls" on public.event_wish_polls
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete event wish polls" on public.event_wish_polls;
create policy "Admins can delete event wish polls" on public.event_wish_polls for delete to authenticated using (public.is_admin());
revoke all on public.event_wish_polls from anon, authenticated;
grant select on public.event_wish_polls to anon, authenticated;
grant insert (wish_id, question, options, allow_other, multi, closed) on public.event_wish_polls to authenticated;  -- admins only (policy)
grant update (question, options, allow_other, multi, closed) on public.event_wish_polls to authenticated;           -- admins only (policy)
grant delete on public.event_wish_polls to authenticated;                                                          -- admins only (policy)
revoke execute on function public.answer_event_wish_poll(bigint, smallint[], text) from public;
revoke execute on function public.event_wish_poll_results() from public;
grant execute on function public.answer_event_wish_poll(bigint, smallint[], text) to anon, authenticated;
grant execute on function public.event_wish_poll_results() to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Game wishes (想玩桌游, wishgames.html): signed-in players can suggest a board game they'd like to play here (their name, the
-- game, a short description, and one optional photo). Everyone can see them and add a "我也想玩 +1" vote. Like event
-- wishes, the person who suggested one can change or delete it, from the same browser or account.
-- Admins: 'watching' (关注中), 'buying' (adopted: 已采纳 · 购买中), 'rejected' (未采纳), then 'bought' (已购买: off the
-- home page, kept on wishgames.html as history). admin_note: the admins' note when adopting or declining (shown in red).
create table if not exists public.game_wishes (
  id bigint generated always as identity primary key,
  name text not null default '' check (char_length(trim(name)) <= 30),
  title text not null check (char_length(trim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 1000),
  photo text check (photo is null or photo ~ '^[0-9a-f]{24}\.(jpg|png|webp)$'),  -- name in the "game-wish-photos" bucket
  status text not null default 'open' check (status in ('open', 'watching', 'buying', 'rejected', 'bought')),
  admin_note text not null default '' check (char_length(admin_note) <= 300),
  votes integer not null default 0,
  token text,                                                     -- the suggesting browser's secret; never readable
  user_id uuid references auth.users (id) on delete set null,    -- the account that suggested it; never readable
  created_at timestamptz not null default now(),
  status_at timestamptz                                           -- when the status last changed (e.g. the day it was bought)
);
create index if not exists game_wishes_by_votes on public.game_wishes (votes desc, created_at desc);
create or replace function public.game_wish_status_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    new.status_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists game_wishes_status_at on public.game_wishes;
create trigger game_wishes_status_at before update on public.game_wishes
  for each row execute function public.game_wish_status_at();

create table if not exists public.game_wish_votes (
  id bigint generated always as identity primary key,
  wish_id bigint not null references public.game_wishes (id) on delete cascade,
  token text not null check (char_length(token) between 16 and 100),
  user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists game_wish_votes_one_per_browser on public.game_wish_votes (wish_id, token);
create unique index if not exists game_wish_votes_one_per_account on public.game_wish_votes (wish_id, user_id) where user_id is not null;
alter table public.game_wish_votes enable row level security;  -- no policies, no grants: only the functions below use it
revoke all on public.game_wish_votes from anon, authenticated;

-- Adds a game wish. At most 20 a minute across the site. Returns the new id.
create or replace function public.add_game_wish(p_name text, p_title text, p_description text, p_photo text, p_token text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  w bigint;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'HVW05';  -- only player accounts can suggest and vote
  end if;
  if p_token is null or char_length(p_token) not between 16 and 100 then
    raise exception 'missing browser secret' using errcode = 'HVW03';
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-game-wishes'));
  if (select count(*) from public.game_wishes where created_at > now() - interval '1 minute') >= 20 then
    raise exception 'Too many suggestions just now, try again in a minute' using errcode = 'HVW01';
  end if;
  insert into public.game_wishes (name, title, description, photo, token, user_id)
  values (trim(coalesce(p_name, '')), trim(p_title), trim(coalesce(p_description, '')), nullif(p_photo, ''), p_token, auth.uid())
  returning id into w;
  return w;
end;
$$;

-- The person who suggested it changes it (p_photo: the new photo's name, '' for none). Returns false if it isn't theirs.
create or replace function public.update_game_wish(p_wish bigint, p_token text, p_name text, p_title text, p_description text, p_photo text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w bigint;
begin
  update public.game_wishes
  set name = trim(coalesce(p_name, '')), title = trim(p_title), description = trim(coalesce(p_description, '')),
      photo = nullif(p_photo, '')
  where id = p_wish and public.is_event_wish_owner(token, user_id, p_token)
  returning id into w;
  return w is not null;
end;
$$;

create or replace function public.delete_game_wish(p_wish bigint, p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w bigint;
begin
  delete from public.game_wishes
  where id = p_wish and public.is_event_wish_owner(token, user_id, p_token)
  returning id into w;
  return w is not null;
end;
$$;

-- "我也想玩 +1", or takes it back. Returns { "voted": …, "votes": … }. Declined or bought ones take no new votes (HVW02).
create or replace function public.toggle_game_wish_vote(p_wish bigint, p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  st text;
  v bigint;
  n integer;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = 'HVW05';  -- only player accounts can suggest and vote
  end if;
  if p_token is null or char_length(p_token) not between 16 and 100 then
    raise exception 'missing browser secret' using errcode = 'HVW03';
  end if;
  select status into st from public.game_wishes where id = p_wish for update;
  if st is null then
    raise exception 'wish not found' using errcode = 'HVW04';
  end if;
  select id into v from public.game_wish_votes
  where wish_id = p_wish and (token = p_token or (auth.uid() is not null and user_id = auth.uid()))
  limit 1;
  if v is not null then
    delete from public.game_wish_votes
    where wish_id = p_wish and (token = p_token or (auth.uid() is not null and user_id = auth.uid()));
  else
    if st in ('rejected', 'bought') then
      raise exception 'this wish is closed' using errcode = 'HVW02';
    end if;
    perform pg_advisory_xact_lock(hashtext('hv-game-wish-votes'));
    if (select count(*) from public.game_wish_votes where created_at > now() - interval '1 minute') >= 120 then
      raise exception 'Too many votes just now, try again in a minute' using errcode = 'HVW01';
    end if;
    insert into public.game_wish_votes (wish_id, token, user_id) values (p_wish, p_token, auth.uid());
  end if;
  select count(*) into n from public.game_wish_votes where wish_id = p_wish;
  update public.game_wishes set votes = n where id = p_wish;
  return jsonb_build_object('voted', v is null, 'votes', n);
end;
$$;

-- Which game wishes this browser / account suggested and voted for: { "mine": [ids], "voted": [ids] }.
create or replace function public.my_game_wish_state(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'mine', coalesce((select jsonb_agg(id) from public.game_wishes w
                      where public.is_event_wish_owner(w.token, w.user_id, p_token)), '[]'::jsonb),
    'voted', coalesce((select jsonb_agg(distinct wish_id) from public.game_wish_votes x
                       where (p_token is not null and char_length(p_token) >= 16 and x.token = p_token)
                          or (auth.uid() is not null and x.user_id = auth.uid())), '[]'::jsonb));
$$;

alter table public.game_wishes enable row level security;
drop policy if exists "Anyone can view game wishes" on public.game_wishes;
create policy "Anyone can view game wishes" on public.game_wishes for select using (true);
drop policy if exists "Admins can change game wishes" on public.game_wishes;
create policy "Admins can change game wishes" on public.game_wishes
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete game wishes" on public.game_wishes;
create policy "Admins can delete game wishes" on public.game_wishes for delete to authenticated using (public.is_admin());
revoke all on public.game_wishes from anon, authenticated;
grant select (id, name, title, description, photo, status, admin_note, votes, created_at, status_at) on public.game_wishes to anon, authenticated;
grant update (status, admin_note) on public.game_wishes to authenticated;  -- admins only (policy)
grant delete on public.game_wishes to authenticated;                       -- admins only (policy)
revoke execute on function public.add_game_wish(text, text, text, text, text) from public;
revoke execute on function public.update_game_wish(bigint, text, text, text, text, text) from public;
revoke execute on function public.delete_game_wish(bigint, text) from public;
revoke execute on function public.toggle_game_wish_vote(bigint, text) from public;
revoke execute on function public.my_game_wish_state(text) from public;
grant execute on function public.add_game_wish(text, text, text, text, text) to anon, authenticated;
grant execute on function public.update_game_wish(bigint, text, text, text, text, text) to anon, authenticated;
grant execute on function public.delete_game_wish(bigint, text) to anon, authenticated;
grant execute on function public.toggle_game_wish_vote(bigint, text) to anon, authenticated;
grant execute on function public.my_game_wish_state(text) to anon, authenticated;

-- Game wish photos: a public bucket so everyone can see them. Signed-in players can add one (random names only; the
-- website shrinks the photo first, and the bucket takes images up to 5 MB) and delete their own (when they change the
-- photo or delete the wish); admins can delete any.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('game-wish-photos', 'game-wish-photos', true, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "Anyone can add game wish photos" on storage.objects;
drop policy if exists "Players can add game wish photos" on storage.objects;
create policy "Players can add game wish photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'game-wish-photos' and name ~ '^[0-9a-f]{24}\.(jpg|png|webp)$');
drop policy if exists "Admins can delete game wish photos" on storage.objects;
drop policy if exists "Players and admins can delete game wish photos" on storage.objects;
create policy "Players and admins can delete game wish photos" on storage.objects
  for delete to authenticated using (bucket_id = 'game-wish-photos' and (owner = auth.uid() or public.is_admin()));

-- ---------------------------------------------------------------------------------------------------------------
-- Event organizers (负责人). Only admins can see the list and manage it. Each event has one main organizer and any
-- number of deputies. Visitors see an organizer's contact details only while they are assigned to an event that is
-- coming up (or was yesterday or today), so the details don't stay public after the event.
create table if not exists public.staff (
  id bigint generated always as identity primary key,
  name text not null check (char_length(trim(name)) between 1 and 30),
  phone text not null default '' check (char_length(phone) <= 30),
  wechat text not null default '' check (char_length(wechat) <= 60),
  xhs text not null default '' check (char_length(xhs) <= 60),           -- 小红书号
  wechat_qr text check (wechat_qr is null or char_length(wechat_qr) <= 200),  -- path in the "staff-qr" bucket
  xhs_qr text check (xhs_qr is null or char_length(xhs_qr) <= 200),
  created_at timestamptz not null default now()
);

create table if not exists public.event_staff (
  event_id bigint not null references public.events (id) on delete cascade,
  staff_id bigint not null references public.staff (id) on delete cascade,
  is_lead boolean not null default false,                -- the main organizer (主负责人)
  sort integer not null default 0,
  primary key (event_id, staff_id)
);
create unique index if not exists event_staff_one_lead on public.event_staff (event_id) where is_lead;
create index if not exists event_staff_by_staff on public.event_staff (staff_id);

alter table public.staff enable row level security;
alter table public.event_staff enable row level security;
drop policy if exists "Admins and current event visitors can view staff" on public.staff;
create policy "Admins and current event visitors can view staff" on public.staff for select using (
  public.is_admin() or exists (
    select 1 from public.event_staff es join public.events e on e.id = es.event_id
    where es.staff_id = staff.id and e.event_date >= current_date - 1));
drop policy if exists "Admins can add staff" on public.staff;
create policy "Admins can add staff" on public.staff for insert to authenticated with check (public.is_admin());
drop policy if exists "Admins can change staff" on public.staff;
create policy "Admins can change staff" on public.staff
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete staff" on public.staff;
create policy "Admins can delete staff" on public.staff for delete to authenticated using (public.is_admin());
drop policy if exists "Anyone can view event staff" on public.event_staff;
create policy "Anyone can view event staff" on public.event_staff for select using (true);

-- Sets an event's organizers in one go (admins only): one main organizer and the deputies, in order.
create or replace function public.set_event_staff(p_event bigint, p_lead bigint, p_deputies bigint[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_lead is null then
    raise exception 'an event needs a main organizer' using errcode = 'HVE06';
  end if;
  delete from public.event_staff where event_id = p_event;
  insert into public.event_staff (event_id, staff_id, is_lead, sort) values (p_event, p_lead, true, 0);
  insert into public.event_staff (event_id, staff_id, is_lead, sort)
  select p_event, d, false, o::integer
  from unnest(coalesce(p_deputies, '{}')) with ordinality as x(d, o)
  where d is not null and d <> p_lead
  on conflict do nothing;
end;
$$;

grant select on public.staff, public.event_staff to anon, authenticated;
grant insert (name, phone, wechat, xhs, wechat_qr, xhs_qr) on public.staff to authenticated;
grant update (name, phone, wechat, xhs, wechat_qr, xhs_qr) on public.staff to authenticated;
grant delete on public.staff to authenticated;
revoke execute on function public.set_event_staff(bigint, bigint, bigint[]) from public, anon;
grant execute on function public.set_event_staff(bigint, bigint, bigint[]) to authenticated;

-- QR codes (微信 / 小红书): a public bucket so event pages can show them. Files get random names and the bucket
-- can't be listed by visitors; only admins can upload, replace or delete.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('staff-qr', 'staff-qr', true, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "Admins can list staff QR codes" on storage.objects;
create policy "Admins can list staff QR codes" on storage.objects
  for select to authenticated using (bucket_id = 'staff-qr' and public.is_admin());
drop policy if exists "Admins can upload staff QR codes" on storage.objects;
create policy "Admins can upload staff QR codes" on storage.objects
  for insert to authenticated with check (bucket_id = 'staff-qr' and public.is_admin());
drop policy if exists "Admins can replace staff QR codes" on storage.objects;
create policy "Admins can replace staff QR codes" on storage.objects
  for update to authenticated using (bucket_id = 'staff-qr' and public.is_admin())
  with check (bucket_id = 'staff-qr' and public.is_admin());
drop policy if exists "Admins can delete staff QR codes" on storage.objects;
create policy "Admins can delete staff QR codes" on storage.objects
  for delete to authenticated using (bucket_id = 'staff-qr' and public.is_admin());

-- ---------------------------------------------------------------------------------------------------------------
-- Event templates: a saved event name, description, start and end time, place and map link, to fill in the event
-- form quickly. Admins only.
-- One template per name (not case-sensitive); saving under an existing name replaces it.
create table if not exists public.event_templates (
  id bigint generated always as identity primary key,
  title text not null check (char_length(trim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 2000),
  updated_at timestamptz not null default now()
);
alter table public.event_templates add column if not exists location text not null default '' check (char_length(location) <= 200);
alter table public.event_templates add column if not exists map_url text not null default ''
  check (map_url = '' or (char_length(map_url) <= 500 and map_url ~* '^https://'));
alter table public.event_templates drop constraint if exists event_templates_description_check;
alter table public.event_templates drop constraint if exists event_templates_description_length;
alter table public.event_templates add constraint event_templates_description_length check (char_length(description) <= 20000);
alter table public.event_templates add column if not exists start_time time;
alter table public.event_templates add column if not exists end_time time;
create unique index if not exists event_templates_one_name on public.event_templates (lower(trim(title)));
alter table public.event_templates enable row level security;
drop policy if exists "Admins can view event templates" on public.event_templates;
create policy "Admins can view event templates" on public.event_templates
  for select to authenticated using (public.is_admin());
drop policy if exists "Admins can add event templates" on public.event_templates;
create policy "Admins can add event templates" on public.event_templates
  for insert to authenticated with check (public.is_admin());
drop policy if exists "Admins can change event templates" on public.event_templates;
create policy "Admins can change event templates" on public.event_templates
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete event templates" on public.event_templates;
create policy "Admins can delete event templates" on public.event_templates
  for delete to authenticated using (public.is_admin());
grant select, delete on public.event_templates to authenticated;
grant insert (title, description, start_time, end_time, location, map_url) on public.event_templates to authenticated;
grant update (title, description, start_time, end_time, location, map_url, updated_at) on public.event_templates to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Player accounts (account.html, profile.html). Anyone can sign up with an email and password (Supabase Auth).
-- A profile has a nickname, up to 5 other names used on scoreboards, and a short bio. Profiles are public (never the
-- email); only the owner (or an admin) can change one. Game records are matched to a player by these names, so each
-- name can belong to only one account.
create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 30),
  aliases text[] not null default '{}',
  bio text not null default '' check (char_length(bio) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.check_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  mine text[];
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  new.name := trim(new.name);
  -- Other names: trimmed, no blanks, no repeats, not the nickname itself.
  new.aliases := coalesce((
    select array_agg(a order by a) from (
      select distinct trim(x) as a from unnest(coalesce(new.aliases, '{}')) x
      where trim(x) <> '' and lower(trim(x)) <> lower(new.name)) s), '{}');
  if cardinality(new.aliases) > 5 or exists (select 1 from unnest(new.aliases) a where char_length(a) > 30) then
    raise exception 'up to 5 other names, 30 characters each' using errcode = 'HVP01';
  end if;
  new.updated_at := now();
  perform pg_advisory_xact_lock(hashtext('hv-profile-names'));
  mine := array_append(new.aliases, new.name);
  if exists (
    select 1 from public.profiles p, unnest(array_append(p.aliases, p.name)) taken
    where p.user_id <> new.user_id and lower(taken) in (select lower(m) from unnest(mine) m)) then
    raise exception 'this name belongs to another account' using errcode = 'HVP02';
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_check on public.profiles;
create trigger profiles_check before insert or update on public.profiles
  for each row execute function public.check_profile();

alter table public.profiles enable row level security;
drop policy if exists "Anyone can view profiles" on public.profiles;
create policy "Anyone can view profiles" on public.profiles for select using (true);
drop policy if exists "Players can create their profile" on public.profiles;
create policy "Players can create their profile" on public.profiles
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "Players can change their profile" on public.profiles;
create policy "Players can change their profile" on public.profiles
  for update to authenticated using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists "Players can delete their profile" on public.profiles;
create policy "Players can delete their profile" on public.profiles
  for delete to authenticated using (user_id = auth.uid() or public.is_admin());
-- 头像: null = the first character of the name (the default look); 'p:<id>' = one of the website's own avatars
-- (js/avatar.js); 'u:<file>' = a picture the player uploaded into the public "avatars" bucket (below).
alter table public.profiles add column if not exists avatar text;
alter table public.profiles drop constraint if exists profiles_avatar_check;
alter table public.profiles add constraint profiles_avatar_check
  check (avatar is null or avatar ~ '^p:[a-z]{1,20}$' or avatar ~ '^u:[0-9a-f]{24}\.(jpg|png|webp)$');
grant select (user_id, name, aliases, bio, avatar, created_at, updated_at) on public.profiles to anon, authenticated;
grant insert (user_id, name, aliases, bio, avatar) on public.profiles to authenticated;
grant update (name, aliases, bio, avatar) on public.profiles to authenticated;

-- Uploaded avatars: a public bucket (everyone sees them). Signed-in players add one under a random name (the website
-- crops it square and makes it small first; the bucket takes images up to 2 MB) and delete their own when they change
-- it; admins can delete any.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "Players can add avatars" on storage.objects;
create policy "Players can add avatars" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and name ~ '^[0-9a-f]{24}\.(jpg|png|webp)$');
drop policy if exists "Players and admins can delete avatars" on storage.objects;
create policy "Players and admins can delete avatars" on storage.objects
  for delete to authenticated using (bucket_id = 'avatars' and (owner = auth.uid() or public.is_admin()));
grant delete on public.profiles to authenticated;

-- A player's contact (手机号 / 微信号, at least one): private, unlike the profile. Only the player and admins can
-- read or change it. Given at sign-up (account.html sends it with the new account; the trigger below saves it) or
-- later on the profile page.
create table if not exists public.profile_contacts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  phone text not null default '' check (char_length(phone) <= 30),
  wechat text not null default '' check (char_length(wechat) <= 60),
  updated_at timestamptz not null default now()
);
alter table public.profile_contacts drop constraint if exists profile_contacts_one;
alter table public.profile_contacts add constraint profile_contacts_one check (trim(phone) <> '' or trim(wechat) <> '');
create or replace function public.check_profile_contact()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;
  end if;
  new.phone := trim(coalesce(new.phone, ''));
  new.wechat := trim(coalesce(new.wechat, ''));
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists profile_contacts_check on public.profile_contacts;
create trigger profile_contacts_check before insert or update on public.profile_contacts
  for each row execute function public.check_profile_contact();
alter table public.profile_contacts enable row level security;
drop policy if exists "Players and admins can view contacts" on public.profile_contacts;
create policy "Players and admins can view contacts" on public.profile_contacts
  for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists "Players can add their contact" on public.profile_contacts;
create policy "Players can add their contact" on public.profile_contacts
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "Players can change their contact" on public.profile_contacts;
create policy "Players can change their contact" on public.profile_contacts
  for update to authenticated using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
revoke all on public.profile_contacts from anon, authenticated;
grant select (user_id, phone, wechat, updated_at) on public.profile_contacts to authenticated;
grant insert (user_id, phone, wechat) on public.profile_contacts to authenticated;
grant update (phone, wechat) on public.profile_contacts to authenticated;

-- A new account made on account.html carries the contact typed there (user metadata "phone" / "wechat"); save it.
create or replace function public.save_new_user_contact()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ph text := left(trim(coalesce(new.raw_user_meta_data ->> 'phone', '')), 30);
  wx text := left(trim(coalesce(new.raw_user_meta_data ->> 'wechat', '')), 60);
begin
  if ph <> '' or wx <> '' then
    insert into public.profile_contacts (user_id, phone, wechat) values (new.id, ph, wx) on conflict (user_id) do nothing;
  end if;
  return new;
exception when others then
  return new;  -- never stop an account from being made
end;
$$;
revoke execute on function public.save_new_user_contact() from public, anon, authenticated;
drop trigger if exists hv_save_new_user_contact on auth.users;
create trigger hv_save_new_user_contact after insert on auth.users
  for each row execute function public.save_new_user_contact();

-- Every saved game in which one of these names played (not case-sensitive), newest first. For profile pages.
create or replace function public.player_scores(p_names text[])
returns setof public.game_scores
language sql
stable
set search_path = ''
as $$
  select s.* from public.game_scores s
  where exists (
    select 1 from jsonb_array_elements(s.players) pl
    where lower(trim(pl ->> 'name')) in (select lower(trim(n)) from unnest(p_names) n where trim(n) <> ''))
    and not s.pending  -- games started at an event whose scores aren't in yet
  order by coalesce(s.played_on, s.played_at::date) desc, s.played_at desc
  limit 2000;
$$;
grant execute on function public.player_scores(text[]) to anon, authenticated;

-- The signed-in player's event sign-ups (for their own profile page).
create or replace function public.my_event_signups()
returns table (event_id bigint, title text, event_date date, event_time time, table_id bigint, game_id text,
               game_name text, table_time time, is_host boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.title, e.event_date, e.start_time, t.id, t.game_id, t.game_name, t.start_time, t.host_player = p.id
  from public.event_players p
  join public.event_tables t on t.id = p.table_id
  join public.events e on e.id = t.event_id
  where auth.uid() is not null and p.user_id = auth.uid()
  order by e.event_date desc, t.start_time nulls last
  limit 500;
$$;
-- One page of the signed-in player's sign-ups: current ones (the event is today or later, by the player's own date,
-- p_today) soonest first, or past ones (p_past) most recent first. Returns { "total": n, "rows": [...] }.
create or replace function public.my_event_signups_page(p_today date, p_past boolean, p_offset integer, p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select e.id as event_id, e.title, e.event_date, e.start_time as event_time, t.id as table_id, t.game_id, t.game_name,
           t.start_time as table_time, t.host_player = p.id as is_host, e.cancelled
    from public.event_players p
    join public.event_tables t on t.id = p.table_id
    join public.events e on e.id = t.event_id
    where auth.uid() is not null and p.user_id = auth.uid()
      and (case when p_past then e.event_date < p_today else e.event_date >= p_today end)
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(x) order by n) from (
        select m.*, row_number() over (order by
                 case when p_past then null else m.event_date end asc,
                 case when p_past then m.event_date end desc,
                 m.table_time nulls last, m.table_id) as n
        from mine m
        order by n
        offset greatest(coalesce(p_offset, 0), 0)
        limit least(greatest(coalesce(p_limit, 10), 1), 50)) x), '[]'::jsonb));
$$;
revoke execute on function public.my_event_signups_page(date, boolean, integer, integer) from public, anon;
grant execute on function public.my_event_signups_page(date, boolean, integer, integer) to authenticated;
-- The signed-in player's sign-ups at one event (so the page knows which are theirs on any device).
create or replace function public.my_event_player_ids(p_event bigint)
returns setof bigint
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.event_players p join public.event_tables t on t.id = p.table_id
  where auth.uid() is not null and p.user_id = auth.uid() and t.event_id = p_event;
$$;
revoke execute on function public.my_event_signups() from public, anon;
revoke execute on function public.my_event_player_ids(bigint) from public, anon;
grant execute on function public.my_event_signups() to authenticated;
grant execute on function public.my_event_player_ids(bigint) to authenticated;

-- Which player account a name belongs to, for sign-ups made without signing in: a name (ignoring case and spaces)
-- that is exactly one account's nickname, one of its aliases, or a name it used when signing up while signed in.
-- A name shared by two accounts belongs to neither. Only used inside the admin functions below.
create or replace function public.player_account_names()
returns table (k text, user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with keys as (
    select lower(trim(p.name)) as k, p.user_id from public.event_players p where p.user_id is not null
    union
    select lower(trim(n)), pr.user_id from public.profiles pr, unnest(array_append(pr.aliases, pr.name)) n
  )
  select keys.k, (array_agg(keys.user_id))[1]
  from keys
  where keys.k <> ''
  group by keys.k
  having count(distinct keys.user_id) = 1;
$$;
revoke execute on function public.player_account_names() from public, anon, authenticated;

-- Signing up (opening or joining a table) under a name that belongs to a player account — its nickname, an alias,
-- or a name it used when signed in — needs that account to be signed in (error HVE09), so a player's sign-ups stay
-- theirs. Admins may use any name. (Adding someone at the table, by the host or an admin, isn't checked.)
create or replace function public.event_name_guard(p_name text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k text := lower(trim(coalesce(p_name, '')));
begin
  if k = '' or public.is_admin() then
    return;
  end if;
  if exists (
    select 1 from (
      select p.user_id from public.event_players p where p.user_id is not null and lower(trim(p.name)) = k
      union
      select pr.user_id from public.profiles pr, unnest(array_append(pr.aliases, pr.name)) n where lower(trim(n)) = k
    ) owners
    where owners.user_id is distinct from auth.uid()
  ) and not exists (
    select 1 from public.profiles pr, unnest(array_append(pr.aliases, pr.name)) n
    where pr.user_id = auth.uid() and lower(trim(n)) = k
  ) and not exists (
    select 1 from public.event_players p where p.user_id = auth.uid() and lower(trim(p.name)) = k
  ) then
    raise exception 'this name belongs to a player account; sign in to use it' using errcode = 'HVE09';
  end if;
end;
$$;
revoke execute on function public.event_name_guard(text) from public, anon, authenticated;

-- Whose sign-up this is. A player signs up for themselves (their account when signed in, else nobody's).
-- Admins don't sign up themselves: they sign up other players. With p_user it's that player account (error HVE10
-- if there's no such account); otherwise a name that belongs to exactly one account is linked to it, and any other
-- name to no account.
create or replace function public.event_signup_user(p_name text, p_user uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    return auth.uid();
  end if;
  if p_user is not null then
    if not exists (select 1 from public.profiles where user_id = p_user) then
      raise exception 'player account not found' using errcode = 'HVE10';
    end if;
    return p_user;
  end if;
  return (select n.user_id from public.player_account_names() n where n.k = lower(trim(coalesce(p_name, ''))));
end;
$$;
revoke execute on function public.event_signup_user(text, uuid) from public, anon, authenticated;

-- Admins only: which of an event's sign-ups belong to a player account, with that account's nickname.
-- (Visitors can't read event_players.user_id; this is how the admin's "来玩的人" list marks 已注册 / 未注册.)
-- by_name: made without signing in, matched to the account by name (see player_account_names).
drop function if exists public.event_player_accounts(bigint);
create or replace function public.event_player_accounts(p_event bigint)
returns table (player_id bigint, user_id uuid, profile_name text, by_name boolean)
language sql
stable
security definer
set search_path = ''
as $$
  with m as (
    select p.id, coalesce(p.user_id, n.user_id) as uid, p.user_id is null as by_name
    from public.event_players p
    join public.event_tables t on t.id = p.table_id
    left join public.player_account_names() n on p.user_id is null and n.k = lower(trim(p.name))
    where public.is_admin() and t.event_id = p_event
  )
  select m.id, m.uid, pr.name, m.by_name
  from m left join public.profiles pr on pr.user_id = m.uid
  where m.uid is not null;
$$;
revoke execute on function public.event_player_accounts(bigint) from public, anon;
grant execute on function public.event_player_accounts(bigint) to authenticated;

-- Admins only: the contact of each of an event's sign-ups: the one given with the sign-up, else the player account's.
create or replace function public.event_contacts(p_event bigint)
returns table (player_id bigint, phone text, wechat text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, coalesce(c.phone, pc.phone, ''), coalesce(c.wechat, pc.wechat, '')
  from public.event_players p
  join public.event_tables t on t.id = p.table_id
  left join public.event_player_contacts c on c.player_id = p.id
  left join public.profile_contacts pc on c.player_id is null and pc.user_id = p.user_id
  where public.is_admin() and t.event_id = p_event and (c.player_id is not null or pc.user_id is not null);
$$;
revoke execute on function public.event_contacts(bigint) from public, anon;
grant execute on function public.event_contacts(bigint) to authenticated;

-- Every signed-in player (and admins): everyone who ever signed up for an event, across all events (events.html?players).
-- Names and counts only, never contacts.
-- Sign-ups belong to a player account (registered) when made while signed in, or when made without signing in
-- under a name that belongs to exactly one account (see player_account_names). The rest are grouped by name
-- (ignoring case and spaces). Player accounts that never signed up are listed too, with 0 events.
-- name: the name they used most recently; events: how many different events; signups: how many tables joined;
-- guest_signups: how many of those were made without signing in.
drop function if exists public.admin_player_roster();
create or replace function public.admin_player_roster()
returns table (user_id uuid, profile_name text, name text, events bigint, signups bigint, guest_signups bigint, first_date date, last_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with s as (
    select coalesce(p.user_id, n.user_id) as uid, p.user_id is null as guest, lower(trim(p.name)) as k, trim(p.name) as name,
           e.id as eid, e.event_date, p.joined_at
    from public.event_players p
    join public.event_tables t on t.id = p.table_id
    join public.events e on e.id = t.event_id
    left join public.player_account_names() n on p.user_id is null and n.k = lower(trim(p.name))
    where auth.uid() is not null
  ), g as (
    select (array_agg(s.uid))[1] as uid,
           (array_agg(s.name order by s.event_date desc, s.joined_at desc))[1] as name,
           count(distinct s.eid) as events, count(*) as signups, count(*) filter (where s.guest) as guest_signups,
           min(s.event_date) as first_date, max(s.event_date) as last_date
    from s
    group by coalesce(s.uid::text, 'n:' || s.k)
  )
  select g.uid, pr.name, g.name, g.events, g.signups, g.guest_signups, g.first_date, g.last_date
  from g left join public.profiles pr on pr.user_id = g.uid
  union all
  select pr.user_id, pr.name, pr.name, 0, 0, 0, null, null
  from public.profiles pr
  where auth.uid() is not null and not exists (select 1 from g where g.uid = pr.user_id);
$$;
revoke execute on function public.admin_player_roster() from public, anon;
grant execute on function public.admin_player_roster() to authenticated;

-- Admins only: tidy up sign-ups made without an account (未注册). Every such sign-up under the name p_old (ignoring
-- case and spaces) gets the name p_new: a correction, or a merge with another guest's name. With p_user they are
-- merged into that player account instead (p_new should then be its nickname), and the old name is added to the
-- account's other names (so games recorded under it count on their profile), unless it already has 5.
-- Returns { "changed": n, "alias": "added" | "had" | "full" | "failed" | null, "old": the old name }.
-- Refused (HVE12) if the person would end up twice at one table.
drop function if exists public.admin_merge_guest(text, text, uuid);
create or replace function public.admin_merge_guest(p_old text, p_new text, p_user uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  k text := lower(trim(coalesce(p_old, '')));
  nw text := trim(coalesce(p_new, ''));
  n integer;
  old_name text;
  pr record;
  alias_state text;
begin
  if not public.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if k = '' or char_length(nw) not between 1 and 30 then
    raise exception 'missing name' using errcode = 'HVE05';
  end if;
  if p_user is not null and not exists (select 1 from public.profiles where user_id = p_user) then
    raise exception 'player account not found' using errcode = 'HVE10';
  end if;
  if exists (
    select 1 from public.event_players g
    join public.event_players o on o.table_id = g.table_id and o.id <> g.id
    where g.user_id is null and lower(trim(g.name)) = k
      and not (o.user_id is null and lower(trim(o.name)) = k)
      and (lower(trim(o.name)) = lower(nw) or (p_user is not null and o.user_id = p_user))) then
    raise exception 'they would be twice at one table' using errcode = 'HVE12';
  end if;
  -- The old name as it was last written (before the update below changes it).
  select trim(name) into old_name from public.event_players
  where user_id is null and lower(trim(name)) = k order by joined_at desc, id desc limit 1;
  update public.event_players set name = nw, user_id = p_user
  where user_id is null and lower(trim(name)) = k;
  get diagnostics n = row_count;
  if p_user is not null and old_name is not null then
    select name, aliases into pr from public.profiles where user_id = p_user for update;
    if lower(trim(pr.name)) = k or exists (select 1 from unnest(pr.aliases) a where lower(trim(a)) = k) then
      alias_state := 'had';
    elsif cardinality(pr.aliases) >= 5 then
      alias_state := 'full';
    else
      begin
        update public.profiles set aliases = array_append(aliases, old_name) where user_id = p_user;
        alias_state := 'added';
      exception when others then
        alias_state := 'failed';  -- e.g. another account already uses that name: keep the merge anyway
      end;
    end if;
  end if;
  return jsonb_build_object('changed', n, 'alias', alias_state, 'old', old_name);
end;
$$;
revoke execute on function public.admin_merge_guest(text, text, uuid) from public, anon;
grant execute on function public.admin_merge_guest(text, text, uuid) to authenticated;

-- ---------- Event feedback (活动反馈) ----------
-- After an event, anyone can tell us how it went: from the event's day until 7 days after. Anonymous unless they
-- choose to give a name; no account is ever stored, only the browser's secret (so one browser gives one answer per
-- event and can change it).
-- Only admins can read the answers, through admin_event_feedback / admin_feedback_summary (never the secret).
-- rating: 1–5 stars (required); likes: what they liked most; again: will they come again; improve: free text.
create table if not exists public.event_feedback (
  id bigint generated always as identity primary key,
  event_id bigint not null references public.events (id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  likes text[] not null default '{}' check (likes <@ array['games', 'people', 'teaching', 'vibe', 'venue', 'other']::text[]),
  again text check (again in ('yes', 'maybe', 'no')),
  improve text not null default '' check (char_length(improve) <= 1000),
  token text not null check (char_length(token) between 16 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, token)
);
-- Anonymous or not: name is empty for anonymous feedback, or the name they chose to give (实名).
-- like_other: what they wrote when they picked "other" among the things they liked.
alter table public.event_feedback add column if not exists name text not null default '' check (char_length(name) <= 30);
alter table public.event_feedback add column if not exists like_other text not null default '' check (char_length(like_other) <= 200);
-- When an admin read it (全部反馈 page, or an event's feedback): null = unread. Changing an answer makes it unread again.
alter table public.event_feedback add column if not exists read_at timestamptz;
alter table public.event_feedback enable row level security;  -- no policies: only the functions below
revoke all on public.event_feedback from anon, authenticated;

-- Gives (or changes) this browser's feedback for an event. Errors: HVF01 feedback isn't open for this event (open from
-- the event's day — a day early to allow for time zones — until 7 days after), HVF02 a bad answer, HVF03 too many
-- just now.
-- p_name: empty for anonymous feedback; p_like_other: kept only when "other" is among the likes.
drop function if exists public.submit_event_feedback(bigint, text, integer, text[], text, text);
create or replace function public.submit_event_feedback(p_event bigint, p_token text, p_rating integer, p_likes text[],
  p_again text, p_improve text, p_name text default '', p_like_other text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  d date;
begin
  select event_date into d from public.events where id = p_event;
  if d is null or current_date < d - 1 or current_date > d + 7 then
    raise exception 'feedback is not open for this event' using errcode = 'HVF01';
  end if;
  if p_token is null or char_length(p_token) not between 16 and 100 or p_rating is null or p_rating not between 1 and 5
     or not (coalesce(p_likes, '{}') <@ array['games', 'people', 'teaching', 'vibe', 'venue', 'other']::text[])
     or (p_again is not null and p_again not in ('yes', 'maybe', 'no')) or char_length(coalesce(p_improve, '')) > 1000
     or char_length(trim(coalesce(p_name, ''))) > 30 or char_length(trim(coalesce(p_like_other, ''))) > 200 then
    raise exception 'bad feedback' using errcode = 'HVF02';
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-event-feedback'));
  if (select count(*) from public.event_feedback where updated_at > now() - interval '1 minute') >= 60 then
    raise exception 'Too much feedback just now, try again in a minute' using errcode = 'HVF03';
  end if;
  insert into public.event_feedback (event_id, rating, likes, again, improve, token, name, like_other)
  values (p_event, p_rating, coalesce((select array_agg(distinct x) from unnest(p_likes) x), '{}'), p_again,
          trim(coalesce(p_improve, '')), p_token, trim(coalesce(p_name, '')),
          case when 'other' = any(coalesce(p_likes, '{}')) then trim(coalesce(p_like_other, '')) else '' end)
  on conflict (event_id, token) do update
  set rating = excluded.rating, likes = excluded.likes, again = excluded.again, improve = excluded.improve,
      name = excluded.name, like_other = excluded.like_other, updated_at = now(), read_at = null;
end;
$$;

-- This browser's own feedback for an event (to show it and change it), or nothing.
drop function if exists public.my_event_feedback(bigint, text);
create or replace function public.my_event_feedback(p_event bigint, p_token text)
returns table (rating smallint, likes text[], again text, improve text, name text, like_other text)
language sql
stable
security definer
set search_path = ''
as $$
  select f.rating, f.likes, f.again, f.improve, f.name, f.like_other from public.event_feedback f
  where f.event_id = p_event and p_token is not null and char_length(p_token) >= 16 and f.token = p_token;
$$;

-- Admins only: every answer for an event, newest first (no browser secret).
drop function if exists public.admin_event_feedback(bigint);
create or replace function public.admin_event_feedback(p_event bigint)
returns table (rating smallint, likes text[], again text, improve text, created_at timestamptz, name text, like_other text)
language sql
stable
security definer
set search_path = ''
as $$
  select f.rating, f.likes, f.again, f.improve, f.created_at, f.name, f.like_other from public.event_feedback f
  where public.is_admin() and f.event_id = p_event
  order by f.created_at desc;
$$;

-- Admins only: how many answers each event has and their average rating (for the event cards).
create or replace function public.admin_feedback_summary()
returns table (event_id bigint, answers bigint, average numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select f.event_id, count(*), round(avg(f.rating), 1) from public.event_feedback f
  where public.is_admin()
  group by f.event_id;
$$;

-- Admins only: every answer for every event (全部反馈 page), newest first, with the event and whether it was read.
create or replace function public.admin_all_feedback()
returns table (id bigint, event_id bigint, event_title text, event_date date, rating smallint, likes text[], again text,
  improve text, name text, like_other text, created_at timestamptz, updated_at timestamptz, is_read boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select f.id, f.event_id, e.title, e.event_date, f.rating, f.likes, f.again, f.improve, f.name, f.like_other,
    f.created_at, f.updated_at, f.read_at is not null
  from public.event_feedback f join public.events e on e.id = f.event_id
  where public.is_admin()
  order by f.updated_at desc;
$$;

-- Admins only: how many answers nobody has read yet (the bubble on the home page).
create or replace function public.admin_feedback_unread()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_admin() then (select count(*)::int from public.event_feedback where read_at is null) else 0 end;
$$;

-- Admins only: marks answers read: those of one event (p_event) or all of them, given or changed up to p_before (what
-- the admin's page has loaded, so an answer that arrives meanwhile stays unread).
create or replace function public.admin_mark_feedback_read(p_event bigint default null, p_before timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  update public.event_feedback set read_at = now()
  where read_at is null and updated_at <= coalesce(p_before, now()) and (p_event is null or event_id = p_event);
end;
$$;
revoke execute on function public.admin_all_feedback() from public, anon;
revoke execute on function public.admin_feedback_unread() from public, anon;
revoke execute on function public.admin_mark_feedback_read(bigint, timestamptz) from public, anon;
grant execute on function public.admin_all_feedback() to authenticated;
grant execute on function public.admin_feedback_unread() to authenticated;
grant execute on function public.admin_mark_feedback_read(bigint, timestamptz) to authenticated;
revoke execute on function public.submit_event_feedback(bigint, text, integer, text[], text, text, text, text) from public;
revoke execute on function public.my_event_feedback(bigint, text) from public;
revoke execute on function public.admin_event_feedback(bigint) from public, anon;
revoke execute on function public.admin_feedback_summary() from public, anon;
grant execute on function public.submit_event_feedback(bigint, text, integer, text[], text, text, text, text) to anon, authenticated;
grant execute on function public.my_event_feedback(bigint, text) to anon, authenticated;
grant execute on function public.admin_event_feedback(bigint) to authenticated;
grant execute on function public.admin_feedback_summary() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Werewolf judge rooms (werewolf.html): the judge's phone keeps the whole game; a room only holds what the players may
-- see (seats alive or out, the sheriff, announced deaths, votes, the speaking timer, roles only once the game is over),
-- so a second screen (a TV, a tablet on the table) can show it. The judge opens a room and gets a 6-character code;
-- only the judge's browser secret can change it; anyone with the code can read it. Rooms are removed after 2 days.
create table if not exists public.werewolf_rooms (
  code text primary key check (code ~ '^[A-Z0-9]{6}$'),
  token text not null check (char_length(token) between 16 and 100),  -- the judge's browser secret
  state jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.werewolf_rooms enable row level security;
-- No policies and no grants: the website only goes through the functions below (the secret is never readable).
revoke all on public.werewolf_rooms from anon, authenticated;

-- Opens a room for this browser's secret and returns its code. At most 30 new rooms a minute across the site.
create or replace function public.werewolf_room_open(p_token text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c text;
begin
  if p_token is null or char_length(p_token) not between 16 and 100 then
    raise exception 'missing browser secret' using errcode = 'HVR01';
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-werewolf-rooms'));
  delete from public.werewolf_rooms where updated_at < now() - interval '2 days';
  if (select count(*) from public.werewolf_rooms where created_at > now() - interval '1 minute') >= 30 then
    raise exception 'Too many rooms opened just now, try again in a minute' using errcode = 'HVR02';
  end if;
  loop
    c := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.werewolf_rooms where code = c);
  end loop;
  insert into public.werewolf_rooms (code, token) values (c, p_token);
  return c;
end;
$$;

-- The judge updates what the players see. Returns false if the room is gone or the secret doesn't match.
create or replace function public.werewolf_room_set(p_code text, p_token text, p_state jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  c text;
begin
  if jsonb_typeof(p_state) is distinct from 'object' or pg_column_size(p_state) > 60000 then
    raise exception 'state must be a small object' using errcode = 'HVR03';
  end if;
  update public.werewolf_rooms set state = p_state, updated_at = now()
  where code = upper(p_code) and token = p_token
  returning code into c;
  return c is not null;
end;
$$;

-- Anyone with the code: { "state": {...}, "updated_at": ... }, or null when there's no such room.
create or replace function public.werewolf_room_get(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('state', state, 'updated_at', updated_at)
  from public.werewolf_rooms where code = upper(p_code);
$$;

revoke execute on function public.werewolf_room_open(text) from public;
revoke execute on function public.werewolf_room_set(text, text, jsonb) from public;
revoke execute on function public.werewolf_room_get(text) from public;
grant execute on function public.werewolf_room_open(text) to anon, authenticated;
grant execute on function public.werewolf_room_set(text, text, jsonb) to anon, authenticated;
grant execute on function public.werewolf_room_get(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Announcements (滚动通告): a scrolling bar at the top of every page (js/announce.js). Admins add, change and remove
-- them; each one shows from starts_on to ends_on (whole days, both included) and several take turns. Visitors can
-- only read the ones not over yet (one day of slack for time zones; the website checks the exact local day).
create table if not exists public.announcements (
  id bigint generated always as identity primary key,
  body text not null check (char_length(trim(body)) between 1 and 200),
  starts_on date not null default current_date,
  ends_on date not null,
  created_at timestamptz not null default now(),
  constraint announcements_dates check (ends_on >= starts_on)
);
alter table public.announcements enable row level security;
drop policy if exists "Anyone can view current announcements" on public.announcements;
create policy "Anyone can view current announcements" on public.announcements
  for select using (ends_on >= current_date - 1 or public.is_admin());
drop policy if exists "Admins can add announcements" on public.announcements;
create policy "Admins can add announcements" on public.announcements for insert to authenticated with check (public.is_admin());
drop policy if exists "Admins can change announcements" on public.announcements;
create policy "Admins can change announcements" on public.announcements
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins can delete announcements" on public.announcements;
create policy "Admins can delete announcements" on public.announcements for delete to authenticated using (public.is_admin());
revoke all on public.announcements from anon, authenticated;
grant select (id, body, starts_on, ends_on, created_at) on public.announcements to anon, authenticated;
grant insert (body, starts_on, ends_on) on public.announcements to authenticated;   -- admins only (policy)
grant update (body, starts_on, ends_on) on public.announcements to authenticated;   -- admins only (policy)
grant delete on public.announcements to authenticated;                              -- admins only (policy)

-- ---------------------------------------------------------------------------------------------------------------
-- Avalon rooms (avalon-room.html, 阿瓦隆开房): an online game where everyone plays on their own phone, signed in to
-- their own account. The host opens a room and gets a 4-digit room number; the others join with it (5–12 players).
-- The server deals the roles and keeps them: each player only ever gets their own role and what it knows, and nobody
-- sees how others voted or which quest cards they played until the vote or quest is over. Everything goes through
-- the functions below (no grants on the tables). Rooms are removed 2 days after their last move.
create table if not exists public.avalon_rooms (
  code text primary key check (code ~ '^[0-9]{4}$'),
  host uuid not null references auth.users (id) on delete cascade,
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'over')),
  settings jsonb not null default '{}',  -- { roles: [optional special roles], lady: true/false }
  state jsonb not null default '{}',     -- what everyone in the room may see
  secret jsonb not null default '{}',    -- votes and quest cards not revealed yet
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.avalon_seats (
  code text not null references public.avalon_rooms (code) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seat integer not null,                 -- 0-based; shown as 1号, 2号…
  name text not null check (char_length(trim(name)) between 1 and 20),
  role text,
  private jsonb not null default '[]',   -- what the Lady of the Lake showed this player: [{ seat, team }]
  joined_at timestamptz not null default now(),
  primary key (code, user_id)
);
-- Simulated players (模拟玩家): an admin in the room can add them and plays all their moves (for trying the game
-- out or filling seats). They have no account: user_id is a made-up id, so it can't point at auth.users.
alter table public.avalon_seats add column if not exists bot boolean not null default false;
alter table public.avalon_seats drop constraint if exists avalon_seats_user_id_fkey;
-- 混子: the seat they chose to follow (secret). 身份偏好: what side a player would like ('good' / 'evil'), when the host allows it.
alter table public.avalon_seats add column if not exists follow integer;
alter table public.avalon_seats add column if not exists pref text;
-- 观众席: signed-in people looking at a room without a seat (seen in the last minute or so). Opening a room makes you a
-- watcher; you take a seat by tapping an empty one (座位按板子空着).
create table if not exists public.avalon_watchers (
  code text not null references public.avalon_rooms (code) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 20),
  seen_at timestamptz not null default now(),
  primary key (code, user_id)
);
alter table public.avalon_rooms enable row level security;
alter table public.avalon_seats enable row level security;
alter table public.avalon_watchers enable row level security;
revoke all on public.avalon_rooms from anon, authenticated;
revoke all on public.avalon_seats from anon, authenticated;
revoke all on public.avalon_watchers from anon, authenticated;

create or replace function public.avalon_team(p_role text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_role in ('merlin', 'percival', 'loyal', 'lancelot_good', 'hunzi') then 'good' else 'evil' end;
$$;

-- The side a seat is on now: 兰斯洛特 swap sides each time a 换边 card is turned (state.lanceSwaps), and a 混子 is
-- on the side of the player they follow.
create or replace function public.avalon_side(p_code text, p_seat integer, p_depth integer default 0)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.avalon_seats;
  swaps integer;
begin
  select * into s from public.avalon_seats where code = p_code and seat = p_seat;
  if not found then return 'good'; end if;
  if s.role in ('lancelot_good', 'lancelot_evil') then
    select coalesce((state->>'lanceSwaps')::int, 0) into swaps from public.avalon_rooms where code = p_code;
    return case when (s.role = 'lancelot_good') = (swaps % 2 = 0) then 'good' else 'evil' end;
  elsif s.role = 'hunzi' then
    if s.follow is null or p_depth > 3 then return 'good'; end if;
    return public.avalon_side(p_code, s.follow, p_depth + 1);
  end if;
  return public.avalon_team(s.role);
end;
$$;
revoke execute on function public.avalon_side(text, integer, integer) from public;

-- Only the special roles the website offers, and the Lady of the Lake on or off.
create or replace function public.avalon_clean_settings(p jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'roles', coalesce((select jsonb_agg(distinct x) from jsonb_array_elements_text(
      case when jsonb_typeof(p->'roles') = 'array' then p->'roles' else '[]'::jsonb end) x
      where x in ('merlin', 'percival', 'morgana', 'mordred', 'oberon', 'hunzi', 'lancelot')), '[]'::jsonb),
    'lady', coalesce((p->>'lady')::boolean, false),
    'excal', coalesce((p->>'excal')::boolean, false),
    -- 预设配置: which preset (for the page) and how many players it is for (null: 自定义, any count 5–12)
    'board', case when p->>'board' ~ '^[a-z0-9]{1,12}$' then p->>'board' end,
    'size', case when p->>'size' ~ '^\d{1,2}$' and (p->>'size')::int between 2 and 12 then (p->>'size')::int end,
    'openVotes', coalesce((p->>'openVotes')::boolean, true),   -- 明票: show who voted what
    'prefs', coalesce((p->>'prefs')::boolean, false),          -- 身份偏好: players may ask for a side
    'randomLeader', coalesce((p->>'randomLeader')::boolean, false),
    -- 强制通过: round3/round5 = the 3rd/5th team of a quest goes without a vote; game5/game7 = after 4/6 rejections
    -- in the whole game the next team goes without a vote (then the count starts again)
    'force', case when p->>'force' in ('round3', 'round5', 'game5', 'game7') then p->>'force' else 'round3' end);
$$;

-- When a room game ends it is saved as a game record (游戏记录, game_scores) of 抵抗组织：阿瓦隆: every player's name,
-- role and side, and which side won. Returns the record's id, or null if it couldn't be saved (e.g. too many records
-- saved in the last minute); the game still ends either way.
create or replace function public.avalon_room_record(p_code text, p_state jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  pl jsonb;
  win text := p_state->>'winner';
  id bigint;
begin
  select jsonb_agg(jsonb_build_object('name', s.name, 'total', case when public.avalon_side(p_code, s.seat) = win then 1 else 0 end,
      'team', public.avalon_side(p_code, s.seat), 'role', s.role) order by s.seat)
    into pl from public.avalon_seats s where s.code = p_code;
  begin
    insert into public.game_scores (game_id, played_on, players, rounds, winner, top_score, round_count, details)
    values ('avalon', current_date, pl, '[]',
      left(coalesce((select string_agg(x->>'name', '、') from jsonb_array_elements(pl) x where (x->>'total')::int = 1), '—'), 400),
      1, least(500, jsonb_array_length(coalesce(p_state->'results', '[]'))),
      jsonb_build_object('mode', 'teams', 'winTeam', win, 'room', true, 'why', p_state->>'why'))
    returning game_scores.id into id;
  exception when others then
    id := null;
  end;
  return id;
end;
$$;
revoke execute on function public.avalon_room_record(text, jsonb) from public;

-- What this player may see of the room, or null when there is no such room. p_as: an admin in the room looks at it
-- as one of the simulated players (that seat number) instead of as themselves.
drop function if exists public.avalon_room_view(text);
create or replace function public.avalon_room_view(p_code text, p_as integer default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  r public.avalon_rooms;
  me public.avalon_seats;
  seated boolean;
  self_seat integer;
  admin boolean := false;
  n integer;
  knows jsonb := '[]';
begin
  -- Anyone may look (旁观), signed in or not; only signed-in players can take a seat.
  select * into r from public.avalon_rooms where code = p_code;
  if not found then
    return null;
  end if;
  select * into me from public.avalon_seats where code = p_code and user_id = uid;
  seated := found;
  self_seat := me.seat;
  admin := uid is not null and public.is_admin();
  if p_as is not null then
    if not admin then raise exception 'Only admins can play simulated players' using errcode = 'HVA17'; end if;
    select * into me from public.avalon_seats where code = p_code and seat = p_as and bot;
    if not found then raise exception 'No such simulated player' using errcode = 'HVA18'; end if;
    seated := true;  -- an admin in the audience can still play the simulated players
  end if;
  select count(*) into n from public.avalon_seats where code = p_code;
  if seated and r.status <> 'lobby' and me.role is not null then
    if me.role = 'merlin' then
      select coalesce(jsonb_agg(jsonb_build_object('seat', s.seat, 'tag', 'evil') order by s.seat), '[]') into knows
      from public.avalon_seats s where s.code = p_code and public.avalon_team(s.role) = 'evil' and s.role <> 'mordred';  -- incl. 坏兰斯洛特
    elsif me.role = 'percival' then
      select coalesce(jsonb_agg(jsonb_build_object('seat', s.seat, 'tag', 'merlin') order by s.seat), '[]') into knows
      from public.avalon_seats s where s.code = p_code and s.role in ('merlin', 'morgana');
    elsif public.avalon_team(me.role) = 'evil' and me.role not in ('oberon', 'lancelot_evil') then
      -- 坏兰斯洛特 doesn't open eyes with the others (and they don't see him)
      select coalesce(jsonb_agg(jsonb_build_object('seat', s.seat, 'tag', 'mate') order by s.seat), '[]') into knows
      from public.avalon_seats s where s.code = p_code and s.user_id <> me.user_id and public.avalon_team(s.role) = 'evil'
        and s.role not in ('oberon', 'lancelot_evil');
    end if;
  end if;
  return jsonb_build_object(
    'code', r.code,
    'signedIn', uid is not null,
    -- how many seats the room has: the preset's player count, or 12 for 自定义
    'cap', coalesce((r.settings->>'size')::int, 12),
    'watchers', (select coalesce(jsonb_agg(jsonb_build_object('name', w.name, 'me', w.user_id = uid,
        'avatar', (select pr.avatar from public.profiles pr where pr.user_id = w.user_id)) order by w.seen_at), '[]')
      from public.avalon_watchers w where w.code = p_code and w.seen_at > now() - interval '75 seconds'
        and not exists (select 1 from public.avalon_seats s where s.code = p_code and s.user_id = w.user_id)),
    'status', r.status,
    'version', r.version,
    'settings', r.settings,
    'state', r.state,
    'host', r.host = uid,
    'n', n,
    'seats', (select coalesce(jsonb_agg(jsonb_build_object('seat', s.seat, 'name', s.name, 'me', seated and s.user_id = me.user_id,
        'self', s.user_id = uid, 'bot', s.bot, 'host', s.user_id = r.host, 'role', case when r.status = 'over' then s.role end,
        'side', case when r.status = 'over' then public.avalon_side(p_code, s.seat) end,
        'follow', case when r.status = 'over' then s.follow end,
        'avatar', (select pr.avatar from public.profiles pr where pr.user_id = s.user_id)) order by s.seat), '[]')
      from public.avalon_seats s where s.code = p_code),
    'admin', admin,
    'self', self_seat,
    -- For an admin: which simulated players have a move to make now (never anything that gives a role away).
    'bots', case when admin then (select coalesce(jsonb_agg(jsonb_build_object('seat', s.seat, 'name', s.name, 'todo',
        r.status = 'playing' and case r.state->>'phase'
          when 'team' then (r.state->>'leader')::int = s.seat
          when 'vote' then not coalesce(r.secret->'votes' ? s.seat::text, false)
          when 'quest' then r.state->'team' @> to_jsonb(s.seat) and not coalesce(r.secret->'cards' ? s.seat::text, false)
          when 'lady' then (r.state->>'lady')::int = s.seat
          when 'hunzi' then false  -- (would give the 混子 away)
          when 'excalGive' then (r.state->>'leader')::int = s.seat
          when 'excalUse' then (r.state->>'sword')::int = s.seat
          else false end) order by s.seat), '[]')
      from public.avalon_seats s where s.code = p_code and s.bot) end,
    'me', case when seated then jsonb_build_object('seat', me.seat, 'name', me.name,
        'role', case when r.status <> 'lobby' then me.role end, 'knows', knows, 'lady', me.private,
        'vote', r.secret->'votes'->(me.seat::text), 'pref', me.pref,
        'card', coalesce(r.secret->'shown'->(me.seat::text), r.secret->'cards'->(me.seat::text))) end,
    'voted', (select coalesce(jsonb_agg(k::int order by k::int), '[]') from jsonb_object_keys(coalesce(r.secret->'votes', '{}')) k),
    'played', (select count(*) from jsonb_object_keys(coalesce(r.secret->'cards', '{}')) k));
end;
$$;

-- Opens a room (the host takes seat 1) and returns its 4-digit number. At most 30 new rooms a minute across the site.
create or replace function public.avalon_room_create(p_name text, p_settings jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  c text;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'HVA01';
  end if;
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 20 then
    raise exception 'Name: 1–20 characters' using errcode = 'HVA02';
  end if;
  perform pg_advisory_xact_lock(hashtext('hv-avalon-rooms'));
  delete from public.avalon_rooms where updated_at < now() - interval '2 days';
  if (select count(*) from public.avalon_rooms where created_at > now() - interval '1 minute') >= 30 then
    raise exception 'Too many rooms opened just now, try again in a minute' using errcode = 'HVA03';
  end if;
  loop
    c := lpad(floor(random() * 10000)::int::text, 4, '0');
    exit when not exists (select 1 from public.avalon_rooms where code = c);
  end loop;
  insert into public.avalon_rooms (code, host, settings) values (c, uid, public.avalon_clean_settings(p_settings));
  -- The host starts in the 观众席 like everyone else and takes a seat when they like.
  insert into public.avalon_watchers (code, user_id, name) values (c, uid, trim(p_name));
  return c;
end;
$$;

-- Every move in a room. p_action: watch { name } (观众席) · sit { seat, name } · stand · join { name } · leave · kick { seat } · move { seat, dir: -1 | 1 } · settings {…} ·
-- start · draft { team: [seats] } (提前车) · propose { team: [seats] } (发起投票) · vote { approve } · quest { success } · lady { seat } · assassin { seat } ·
-- restart · close. Returns the room as avalon_room_view shows it (null once closed).
create or replace function public.avalon_room_act(p_code text, p_action text, p_args jsonb default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  r public.avalon_rooms;
  me public.avalon_seats;
  seated boolean;
  n integer;
  st jsonb;
  sec jsonb;
  roles text[];
  extra text[];
  evil_n integer;
  sizes integer[];
  q integer;
  t integer;
  team jsonb;
  yes integer;
  fails integer;
  ok boolean;
  goods integer;
  bads integer;
  trole text;
  i integer;
  v_as integer;
  cap integer;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = 'HVA01';
  end if;
  select * into r from public.avalon_rooms where code = p_code for update;
  if not found then
    raise exception 'No such room' using errcode = 'HVA04';
  end if;
  select * into me from public.avalon_seats where code = p_code and user_id = uid;
  seated := found;
  select count(*) into n from public.avalon_seats where code = p_code;
  st := r.state;
  sec := r.secret;
  p_args := coalesce(p_args, '{}');
  v_as := case when p_args->>'as' ~ '^\d+$' then (p_args->>'as')::int end;
  cap := coalesce((r.settings->>'size')::int, 12);

  if p_action = 'watch' then  -- 观众席: "I'm looking at this room" (sent now and then while the page is open)
    if not seated and char_length(trim(coalesce(p_args->>'name', ''))) between 1 and 20 then
      insert into public.avalon_watchers (code, user_id, name) values (p_code, uid, trim(p_args->>'name'))
      on conflict (code, user_id) do update set name = excluded.name, seen_at = now();
    end if;
    return public.avalon_room_view(p_code);

  -- sit { seat, name }: take an empty seat (or move to it); join { name }: the first empty seat. stand: back to watching.
  elsif p_action in ('join', 'sit') then
    if char_length(trim(coalesce(p_args->>'name', ''))) not between 1 and 20 then
      raise exception 'Name: 1–20 characters' using errcode = 'HVA02';
    end if;
    if r.status <> 'lobby' then
      if seated then
        update public.avalon_seats set name = trim(p_args->>'name') where code = p_code and user_id = uid;
        return public.avalon_room_view(p_code);
      end if;
      raise exception 'The game has started' using errcode = 'HVA05';
    end if;
    t := case when p_action = 'sit' and p_args->>'seat' ~ '^\d+$' then (p_args->>'seat')::int
      else (select min(g) from generate_series(0, cap - 1) g where not exists (
        select 1 from public.avalon_seats x where x.code = p_code and x.seat = g)) end;
    if t is null then raise exception 'The room is full' using errcode = 'HVA06'; end if;
    if t < 0 or t >= cap then raise exception 'No such seat' using errcode = 'HVA08'; end if;
    if exists (select 1 from public.avalon_seats x where x.code = p_code and x.seat = t and x.user_id <> uid) then
      raise exception 'That seat is taken' using errcode = 'HVA22';
    end if;
    if seated then
      update public.avalon_seats set seat = t, name = trim(p_args->>'name') where code = p_code and user_id = uid;
    else
      insert into public.avalon_seats (code, user_id, seat, name) values (p_code, uid, t, trim(p_args->>'name'));
    end if;
    insert into public.avalon_watchers (code, user_id, name) values (p_code, uid, trim(p_args->>'name'))
    on conflict (code, user_id) do update set name = excluded.name, seen_at = now();

  elsif p_action = 'stand' then
    if r.status = 'playing' then raise exception 'Not during a game' using errcode = 'HVA05'; end if;
    if seated then
      insert into public.avalon_watchers (code, user_id, name) values (p_code, uid, me.name)
      on conflict (code, user_id) do update set seen_at = now();
      delete from public.avalon_seats where code = p_code and user_id = uid;
      if r.status = 'over' then
        r.status := 'lobby'; st := '{}'; sec := '{}';
        update public.avalon_seats set role = null, private = '[]' where code = p_code;
      end if;
    end if;

  elsif p_action = 'pref' then
    if not seated then raise exception 'You are not in this room' using errcode = 'HVA11'; end if;
    if r.status <> 'lobby' then raise exception 'Only before the game starts' using errcode = 'HVA05'; end if;
    update public.avalon_seats set pref = case when p_args->>'pref' in ('good', 'evil') then p_args->>'pref' end
    where code = p_code and user_id = uid;

  elsif p_action = 'addBot' then
    if not public.is_admin() then raise exception 'Only admins can add simulated players' using errcode = 'HVA17'; end if;
    if r.status <> 'lobby' then raise exception 'The game has started' using errcode = 'HVA05'; end if;
    t := case when p_args->>'seat' ~ '^\d+$' and (p_args->>'seat')::int < cap and not exists (
        select 1 from public.avalon_seats x where x.code = p_code and x.seat = (p_args->>'seat')::int) then (p_args->>'seat')::int
      else (select min(g) from generate_series(0, cap - 1) g where not exists (
        select 1 from public.avalon_seats x where x.code = p_code and x.seat = g)) end;
    if t is null then raise exception 'The room is full' using errcode = 'HVA06'; end if;
    insert into public.avalon_seats (code, user_id, seat, name, bot)
    values (p_code, gen_random_uuid(), t, left(coalesce(nullif(trim(p_args->>'name'), ''),
      '模拟' || (select min(k) from generate_series(1, 13) k where not exists (
        select 1 from public.avalon_seats x where x.code = p_code and x.bot and x.name = '模拟' || k))), 20), true);

  elsif p_action = 'leave' or p_action = 'kick' then
    if p_action = 'kick' then
      select * into me from public.avalon_seats where code = p_code and seat = (p_args->>'seat')::int;
      if not found then raise exception 'No such seat' using errcode = 'HVA08'; end if;
      if r.host <> uid and not (me.bot and public.is_admin()) then
        raise exception 'Only the host can do that' using errcode = 'HVA07';
      end if;
    elsif not seated then  -- a watcher leaving the room
      delete from public.avalon_watchers where code = p_code and user_id = uid;
      if r.host = uid then
        select user_id into r.host from public.avalon_watchers where code = p_code and seen_at > now() - interval '75 seconds' order by seen_at desc limit 1;
        if r.host is null then
          select user_id into r.host from public.avalon_seats where code = p_code and not bot order by seat limit 1;
        end if;
        if r.host is null then
          delete from public.avalon_rooms where code = p_code;
          return null;
        end if;
        update public.avalon_rooms set host = r.host where code = p_code;
      end if;
      return public.avalon_room_view(p_code);
    end if;
    if r.status = 'playing' then raise exception 'Not during a game' using errcode = 'HVA05'; end if;
    -- (seats stay where they are: the others keep their seat numbers; a kicked player goes back to watching)
    delete from public.avalon_seats where code = p_code and user_id = me.user_id;
    if p_action = 'leave' then
      delete from public.avalon_watchers where code = p_code and user_id = me.user_id;
    end if;
    if p_action = 'leave' and me.user_id = r.host then
      select user_id into r.host from public.avalon_seats where code = p_code and not bot order by seat limit 1;
      if r.host is null then
        select user_id into r.host from public.avalon_watchers where code = p_code and seen_at > now() - interval '75 seconds' order by seen_at desc limit 1;
      end if;
      if r.host is null then
        delete from public.avalon_rooms where code = p_code;
        return null;
      end if;
    end if;
    if r.status = 'over' then  -- someone left after a game: back to the lobby
      r.status := 'lobby'; st := '{}'; sec := '{}';
      update public.avalon_seats set role = null, private = '[]' where code = p_code;
    end if;

  elsif p_action in ('move', 'settings', 'start', 'restart', 'close') then
    if r.host <> uid then raise exception 'Only the host can do that' using errcode = 'HVA07'; end if;
    if p_action = 'close' then
      delete from public.avalon_rooms where code = p_code;
      return null;
    elsif p_action = 'restart' then
      r.status := 'lobby'; st := '{}'; sec := '{}';
      update public.avalon_seats set role = null, private = '[]' where code = p_code;
    elsif r.status <> 'lobby' then
      raise exception 'Only before the game starts' using errcode = 'HVA05';
    elsif p_action = 'move' then
      i := (p_args->>'seat')::int;
      t := i + (p_args->>'dir')::int;
      if i between 0 and n - 1 and t between 0 and n - 1 and t <> i then
        update public.avalon_seats set seat = case when seat = i then t else i end where code = p_code and seat in (i, t);
      end if;
    elsif p_action = 'settings' then
      r.settings := public.avalon_clean_settings(p_args);
      -- Fewer seats now: players past the last seat move to empty seats, or back to watching if there are none.
      cap := coalesce((r.settings->>'size')::int, 12);
      for i in select seat from public.avalon_seats where code = p_code and seat >= cap order by seat loop
        t := (select min(g) from generate_series(0, cap - 1) g where not exists (
          select 1 from public.avalon_seats x where x.code = p_code and x.seat = g));
        if t is null then
          insert into public.avalon_watchers (code, user_id, name)
          select code, user_id, name from public.avalon_seats where code = p_code and seat = i and not bot
          on conflict (code, user_id) do update set seen_at = now();
          delete from public.avalon_seats where code = p_code and seat = i;
        else
          update public.avalon_seats set seat = t where code = p_code and seat = i;
        end if;
      end loop;
    else -- start
      -- Seats are numbered 1… in table order, with no gaps (自定义 may have empty seats in between).
      update public.avalon_seats s set seat = x.k - 1
      from (select user_id, row_number() over (order by seat) k from public.avalon_seats where code = p_code) x
      where s.code = p_code and s.user_id = x.user_id;
      -- 2–4 players only for the 2人测试 preset (a quick try, never saved).
      if r.settings->>'size' is not null and (r.settings->>'size')::int <> n then
        raise exception 'This preset is for % players', r.settings->>'size' using errcode = 'HVA21';
      end if;
      if n not between (case when r.settings->>'size' is not null and (r.settings->>'size')::int < 5 then 2 else 5 end) and 12 then
        raise exception '5–12 players' using errcode = 'HVA09';
      end if;
      -- 11–12 players (民间扩展): 7 good + 4 / 5 evil, quests 3-4-5-6-6 (the 4th needs 2 fails).
      evil_n := case when n <= 4 then 1 when n <= 6 then 2 when n <= 9 then 3 when n <= 11 then 4 else 5 end;
      sizes := case n when 5 then array[2,3,2,3,3] when 6 then array[2,3,4,3,4] when 7 then array[2,3,3,4,4]
        when 11 then array[3,4,5,6,6] when 12 then array[3,4,5,6,6] when 8 then array[3,4,4,5,5] when 9 then array[3,4,4,5,5]
        when 10 then array[3,4,4,5,5] else array[1,2,1,2,2] end;
      select coalesce(array_agg(x), '{}') into roles from jsonb_array_elements_text(r.settings->'roles') x where x in ('merlin', 'percival', 'hunzi');
      select coalesce(array_agg(x), '{}') into extra from jsonb_array_elements_text(r.settings->'roles') x where x in ('morgana', 'mordred', 'oberon');
      if 'merlin' = any(roles) then extra := extra || 'assassin'::text; end if;
      if r.settings->'roles' ? 'lancelot' then  -- 兰斯洛特: one on each side
        roles := roles || 'lancelot_good'::text;
        extra := extra || 'lancelot_evil'::text;
      end if;
      if cardinality(extra) > evil_n or cardinality(roles) > n - evil_n then
        raise exception 'Too many special roles for % players', n using errcode = 'HVA10';
      end if;
      -- Evil roles first, then good ones, each shuffled; seats in random order, or with 身份偏好 those who asked for
      -- evil first and those who asked for good last.
      select coalesce(array_agg(x order by random()), '{}') into extra from unnest(extra || array_fill('minion'::text, array[evil_n - cardinality(extra)])) x;
      select coalesce(array_agg(x order by random()), '{}') into roles from unnest(roles || array_fill('loyal'::text, array[n - evil_n - cardinality(roles)])) x;
      roles := extra || roles;
      update public.avalon_seats a set role = roles[o.k], private = '[]', follow = null
      from (select seat, row_number() over (order by
          case when coalesce((r.settings->>'prefs')::boolean, false) then case pref when 'evil' then 0 when 'good' then 2 else 1 end else 1 end,
          random()) as k
        from public.avalon_seats where code = p_code) o
      where a.code = p_code and a.seat = o.seat;
      t := case when coalesce((r.settings->>'randomLeader')::boolean, false) then floor(random() * n)::int else 0 end;
      r.status := 'playing';
      sec := '{}';
      st := jsonb_build_object('phase', 'team', 'quest', 0, 'leader', t, 'rejects', 0, 'team', '[]'::jsonb,
        'sizes', to_jsonb(sizes), 'twoFails', n >= 7, 'results', '[]'::jsonb, 'history', '[]'::jsonb,
        'lady', case when (r.settings->>'lady')::boolean then (t + n - 1) % n end,
        'ladyUsed', case when (r.settings->>'lady')::boolean then jsonb_build_array((t + n - 1) % n) else '[]'::jsonb end,
        'ladyLog', '[]'::jsonb, 'excal', coalesce((r.settings->>'excal')::boolean, false), 'excalLog', '[]'::jsonb,
        'force', coalesce(r.settings->>'force', 'round3'), 'grejects', 0,
        'openVotes', coalesce((r.settings->>'openVotes')::boolean, true),
        'lance', r.settings->'roles' ? 'lancelot', 'lanceSwaps', 0, 'lanceLeft', jsonb_build_object('swap', 2, 'none', 5), 'lanceLog', '[]'::jsonb,
        'hunzi', r.settings->'roles' ? 'hunzi');
      if r.settings->'roles' ? 'hunzi' then st := st || jsonb_build_object('phase', 'hunzi'); end if;
    end if;

  else -- moves during the game
    if r.status <> 'playing' then raise exception 'The game is not on' using errcode = 'HVA05'; end if;
    if not seated and v_as is null then raise exception 'You are not in this room' using errcode = 'HVA11'; end if;
    if v_as is not null then  -- an admin plays a simulated player's move
      if not public.is_admin() then raise exception 'Only admins can play simulated players' using errcode = 'HVA17'; end if;
      select * into me from public.avalon_seats where code = p_code and seat = v_as and bot;
      if not found then raise exception 'No such simulated player' using errcode = 'HVA18'; end if;
    end if;
    q := (st->>'quest')::int;

    -- draft (提前车): the leader shows a team for the table to talk about, and may change it as often as they like;
    -- propose (发起投票): only after the leader has shown a draft; the team voted on may differ from it (changed picks go
    -- straight to the vote, and become the draft too). The draft stays
    -- (draftBy = whose it is) and is dropped when the next quest starts.
    -- House rule: after 2 teams in a row are rejected in a quest, the next leader's team goes straight to the quest
    -- (直接发车): no draft and no vote.
    if p_action = 'follow' then  -- 混子 picks who to follow, before the first team
      t := (p_args->>'seat')::int;
      if st->>'phase' <> 'hunzi' or me.role <> 'hunzi' then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
      if t is null or t < 0 or t >= n or t = me.seat then raise exception 'Pick someone else' using errcode = 'HVA15'; end if;
      update public.avalon_seats set follow = t, private = private || jsonb_build_array(jsonb_build_object('kind', 'follow', 'seat', t))
      where code = p_code and seat = me.seat;
      st := st || jsonb_build_object('phase', 'team');

    elsif p_action in ('draft', 'propose') then
      if st->>'phase' <> 'team' or (st->>'leader')::int <> me.seat then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
      select coalesce(jsonb_agg(distinct (x)::int), '[]') into team from jsonb_array_elements_text(
        case when jsonb_typeof(p_args->'team') = 'array' then p_args->'team' else '[]'::jsonb end) x where x ~ '^\d+$' and x::int < n;
      if jsonb_array_length(team) <> (st->'sizes'->>q)::int then
        raise exception 'This quest needs % players', st->'sizes'->>q using errcode = 'HVA13';
      end if;
      if p_action = 'draft' then
        st := st || jsonb_build_object('draft', team, 'draftBy', me.seat, 'draftN',
          case when (st->>'draftBy')::int = me.seat then coalesce((st->>'draftN')::int, 0) + 1 else 1 end);
      elsif (case coalesce(st->>'force', 'round3') when 'round5' then (st->>'rejects')::int >= 4
          when 'game5' then coalesce((st->>'grejects')::int, 0) >= 4 when 'game7' then coalesce((st->>'grejects')::int, 0) >= 6
          else (st->>'rejects')::int >= 2 end) then
        st := jsonb_set(st, '{history}', (st->'history') || jsonb_build_array(jsonb_build_object(
          'quest', q, 'leader', st->'leader', 'team', team, 'ok', true, 'forced', true, 'drafts', 0, 'yes', '[]'::jsonb, 'no', '[]'::jsonb)));
        st := st || jsonb_build_object('team', team, 'draft', team, 'grejects', 0,
          'phase', case when (st->>'excal')::boolean then 'excalGive' else 'quest' end);
        sec := jsonb_build_object('cards', '{}'::jsonb);
      else
        if (st->>'draftBy')::int is distinct from me.seat then
          raise exception 'Show the team as a draft first' using errcode = 'HVA20';
        end if;
        st := st || jsonb_build_object('team', team, 'draft', team, 'phase', 'vote');
        sec := jsonb_build_object('votes', '{}'::jsonb);
      end if;

    elsif p_action = 'vote' then
      if st->>'phase' <> 'vote' then raise exception 'Not voting now' using errcode = 'HVA12'; end if;
      if sec->'votes' ? me.seat::text then raise exception 'Already voted' using errcode = 'HVA19'; end if;  -- votes are final
      sec := jsonb_set(sec, array['votes', me.seat::text], to_jsonb(coalesce((p_args->>'approve')::boolean, false)));
      if (select count(*) from jsonb_object_keys(sec->'votes')) >= n then
        select count(*) into yes from jsonb_each(sec->'votes') e where e.value = 'true';
        ok := yes * 2 > n;
        st := jsonb_set(st, '{history}', (st->'history') || jsonb_build_array(jsonb_build_object(
          'quest', q, 'leader', st->'leader', 'team', st->'team', 'ok', ok, 'drafts', case when (st->>'draftBy')::int = (st->>'leader')::int then coalesce((st->>'draftN')::int, 0) else 0 end,
          'yesN', yes, 'noN', n - yes, 'hidden', not coalesce((st->>'openVotes')::boolean, true),
          'yes', case when coalesce((st->>'openVotes')::boolean, true) then (select coalesce(jsonb_agg(k::int order by k::int), '[]') from jsonb_each(sec->'votes') e(k, v) where v = 'true') else '[]' end,
          'no', case when coalesce((st->>'openVotes')::boolean, true) then (select coalesce(jsonb_agg(k::int order by k::int), '[]') from jsonb_each(sec->'votes') e(k, v) where v = 'false') else '[]' end)));
        if ok then
          st := st || jsonb_build_object('phase', case when (st->>'excal')::boolean then 'excalGive' else 'quest' end);
          sec := jsonb_build_object('cards', '{}'::jsonb);
        else
          -- (no "5 rejections: evil wins": a team is forced through first, see 强制通过)
          st := st || jsonb_build_object('rejects', (st->>'rejects')::int + 1, 'grejects', coalesce((st->>'grejects')::int, 0) + 1,
            'phase', 'team', 'team', '[]'::jsonb, 'leader', ((st->>'leader')::int + 1) % n);
          sec := '{}';
        end if;
      end if;

    -- 石中剑 (Excalibur): once a team is on its way the leader gives the sword to another team member (excalGive);
    -- after all cards are played its holder may flip one other member's card (excal), and only they see what that
    -- card was. Who used it on whom is public.
    elsif p_action = 'excalGive' then
      t := (p_args->>'seat')::int;
      if st->>'phase' <> 'excalGive' or (st->>'leader')::int <> me.seat then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
      if t is null or t = me.seat or not (st->'team' @> to_jsonb(t)) then raise exception 'Pick someone else' using errcode = 'HVA15'; end if;
      st := st || jsonb_build_object('sword', t, 'phase', 'quest');

    elsif p_action in ('quest', 'excal') then
      if p_action = 'quest' then
        if st->>'phase' <> 'quest' or not (st->'team' @> to_jsonb(me.seat)) then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
        if sec->'cards' ? me.seat::text then raise exception 'Already played' using errcode = 'HVA14'; end if;
        -- Good players can only play success (by the side they are on now: 兰斯洛特 may have swapped, a 混子 follows
        -- someone). A 混子 may try to fail without knowing their side: they see the card they chose.
        sec := jsonb_set(sec, array['cards', me.seat::text],
          to_jsonb(public.avalon_side(p_code, me.seat) = 'good' or coalesce((p_args->>'success')::boolean, true)));
        if me.role = 'hunzi' then
          sec := sec || jsonb_build_object('shown', coalesce(sec->'shown', '{}'::jsonb) || jsonb_build_object(me.seat::text, coalesce((p_args->>'success')::boolean, true)));
        end if;
        ok := (select count(*) from jsonb_object_keys(sec->'cards')) >= jsonb_array_length(st->'team');
        if ok and (st->>'excal')::boolean and st->>'sword' is not null then
          st := st || jsonb_build_object('phase', 'excalUse');
          ok := false;  -- wait for the sword
        end if;
      else
        if st->>'phase' <> 'excalUse' or (st->>'sword')::int <> me.seat then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
        t := (p_args->>'seat')::int;
        if t is not null then
          if t = me.seat or not (st->'team' @> to_jsonb(t)) then raise exception 'Pick someone else' using errcode = 'HVA15'; end if;
          update public.avalon_seats set private = private || jsonb_build_array(jsonb_build_object(
            'kind', 'excal', 'seat', t, 'quest', q, 'card', sec->'cards'->(t::text)))
          where code = p_code and seat = me.seat;
          sec := jsonb_set(sec, array['cards', t::text], to_jsonb(not (sec->'cards'->>(t::text))::boolean));
        end if;
        st := st || jsonb_build_object('excalLog', coalesce(st->'excalLog', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
          'quest', q, 'by', me.seat, 'to', t)));
        ok := true;
      end if;
      if ok then
        select count(*) into fails from jsonb_each(sec->'cards') e where e.value = 'false';
        ok := fails < case when q = 3 and (st->>'twoFails')::boolean then 2 else 1 end;
        st := jsonb_set(st, '{results}', (st->'results') || jsonb_build_array(jsonb_build_object(
          'quest', q, 'team', st->'team', 'leader', st->'leader', 'fails', fails, 'ok', ok)));
        sec := '{}';
        select count(*) filter (where (x->>'ok')::boolean), count(*) filter (where not (x->>'ok')::boolean)
          into goods, bads from jsonb_array_elements(st->'results') x;
        if bads >= 3 then
          r.status := 'over';
          st := st || jsonb_build_object('phase', 'over', 'winner', 'evil', 'why', 'quests');
        elsif goods >= 3 then
          if exists (select 1 from public.avalon_seats where code = p_code and role = 'assassin') then
            st := st || jsonb_build_object('phase', 'assassin');
          else
            r.status := 'over';
            st := st || jsonb_build_object('phase', 'over', 'winner', 'good', 'why', 'quests');
          end if;
        else
          -- 兰斯洛特: from the 3rd quest on, a loyalty card is turned before each quest (2 换边 among 7 cards).
          if coalesce((st->>'lance')::boolean, false) and q + 1 >= 2 then
            goods := coalesce((st->'lanceLeft'->>'swap')::int, 0);
            bads := coalesce((st->'lanceLeft'->>'none')::int, 0);
            ok := goods + bads > 0 and random() * (goods + bads) < goods;
            st := st || jsonb_build_object('lanceLeft', jsonb_build_object('swap', goods - case when ok then 1 else 0 end, 'none', bads - case when ok then 0 else 1 end),
              'lanceSwaps', coalesce((st->>'lanceSwaps')::int, 0) + case when ok then 1 else 0 end,
              'lanceLog', coalesce(st->'lanceLog', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('quest', q + 1, 'swap', ok)));
            update public.avalon_rooms set state = st where code = p_code;  -- avalon_side reads the swaps from the room
          end if;
          st := (st - 'draft' - 'draftBy' - 'draftN' - 'sword') || jsonb_build_object('quest', q + 1, 'rejects', 0, 'team', '[]'::jsonb, 'leader', ((st->>'leader')::int + 1) % n,
            'phase', case when st->'lady' is not null and st->>'lady' is not null and q between 1 and 3 then 'lady' else 'team' end);
        end if;
      end if;

    elsif p_action = 'lady' then
      t := (p_args->>'seat')::int;
      if st->>'phase' <> 'lady' or (st->>'lady')::int <> me.seat then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
      if t is null or t < 0 or t >= n or st->'ladyUsed' @> to_jsonb(t) then raise exception 'Pick someone else' using errcode = 'HVA15'; end if;
      select role into trole from public.avalon_seats where code = p_code and seat = t;
      update public.avalon_seats set private = private || jsonb_build_array(jsonb_build_object('seat', t, 'team', public.avalon_side(p_code, t)))
      where code = p_code and seat = me.seat;
      st := st || jsonb_build_object('lady', t, 'phase', 'team', 'ladyUsed', (st->'ladyUsed') || to_jsonb(t),
        'ladyLog', (st->'ladyLog') || jsonb_build_array(jsonb_build_object('from', me.seat, 'to', t, 'after', q - 1)));

    elsif p_action = 'assassin' then
      t := (p_args->>'seat')::int;
      if st->>'phase' <> 'assassin' or me.role <> 'assassin' then raise exception 'Not your turn' using errcode = 'HVA12'; end if;
      if t is null or t < 0 or t >= n or t = me.seat then raise exception 'Pick someone else' using errcode = 'HVA15'; end if;
      select role into trole from public.avalon_seats where code = p_code and seat = t;
      r.status := 'over';
      st := st || jsonb_build_object('phase', 'over', 'target', t,
        'winner', case when trole = 'merlin' then 'evil' else 'good' end,
        'why', case when trole = 'merlin' then 'merlinKilled' else 'merlinSafe' end);
    else
      raise exception 'Unknown action' using errcode = 'HVA16';
    end if;
  end if;

  -- The game just ended: save it as a game record.
  -- (Not with simulated players: those games are only tries.)
  if r.status = 'over' and (select status from public.avalon_rooms where code = p_code) = 'playing' then
    if n < 5 or exists (select 1 from public.avalon_seats where code = p_code and bot) then
      st := st || jsonb_build_object('noRecord', true);
    else
      st := st || jsonb_build_object('scoreId', public.avalon_room_record(p_code, st));
    end if;
  end if;
  update public.avalon_rooms set status = r.status, host = r.host, settings = r.settings, state = st, secret = sec,
    version = version + 1, updated_at = now()
  where code = p_code;
  return public.avalon_room_view(p_code, case when v_as is not null and exists (
    select 1 from public.avalon_seats where code = p_code and seat = v_as and bot) then v_as end);
end;
$$;

revoke execute on function public.avalon_room_view(text, integer) from public;
revoke execute on function public.avalon_room_create(text, jsonb) from public;
revoke execute on function public.avalon_room_act(text, text, jsonb) from public;
grant execute on function public.avalon_room_view(text, integer) to anon, authenticated;
grant execute on function public.avalon_room_create(text, jsonb) to authenticated;
grant execute on function public.avalon_room_act(text, text, jsonb) to authenticated;
