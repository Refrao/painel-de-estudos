-- Rode uma vez no SQL Editor do Supabase
create table public.nodes (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  parent_id uuid references public.nodes on delete cascade,
  nome text not null,
  peso int not null default 3 check (peso between 1 and 5),
  nota text not null default ''
);

create table public.baterias (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  node_id uuid not null references public.nodes on delete cascade,
  data date not null,
  total int not null check (total > 0),
  acertos int not null check (acertos between 0 and total),
  chutes int not null default 0 check (chutes between 0 and acertos),
  minutos int not null default 0 check (minutos >= 0),
  teoria int not null default 0,
  pegadinha int not null default 0,
  desatencao int not null default 0,
  lei_seca int not null default 0
);

create table public.simulados (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  data date not null,
  nome text not null,
  certas int not null,
  erradas int not null,
  brancos int not null default 0,
  penalidade numeric not null default 0,
  minutos int not null,
  ini_acertos int not null default 0,
  ini_total int not null default 0,
  fim_acertos int not null default 0,
  fim_total int not null default 0
);

alter table public.nodes enable row level security;
alter table public.baterias enable row level security;
alter table public.simulados enable row level security;

grant select, insert, update, delete on public.nodes, public.baterias, public.simulados to authenticated;

create policy "dono" on public.nodes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "dono" on public.baterias for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "dono" on public.simulados for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create table public.agenda (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  data date not null,
  inicio text not null default '',
  titulo text not null,
  descricao text not null default '',
  feito boolean not null default false
);
alter table public.agenda enable row level security;
grant select, insert, update, delete on public.agenda to authenticated;
create policy "dono" on public.agenda for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
