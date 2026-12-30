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

-- Vários editais
create table public.editais (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  nome text not null
);
alter table public.editais enable row level security;
grant select, insert, update, delete on public.editais to authenticated;
create policy "dono" on public.editais for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
insert into public.editais (user_id, nome) select id, 'Banco Central' from auth.users;
alter table public.nodes add column edital_id uuid references public.editais on delete cascade;
alter table public.simulados add column edital_id uuid references public.editais on delete cascade;
alter table public.agenda add column edital_id uuid references public.editais on delete cascade;
update public.nodes t set edital_id = e.id from public.editais e where e.user_id = t.user_id;
update public.simulados t set edital_id = e.id from public.editais e where e.user_id = t.user_id;
update public.agenda t set edital_id = e.id from public.editais e where e.user_id = t.user_id;
alter table public.nodes alter column edital_id set not null;
alter table public.simulados alter column edital_id set not null;
alter table public.agenda alter column edital_id set not null;

-- Etiquetas: um tema pode cair em mais de um edital
alter table public.nodes add column tags uuid[] not null default '{}';

-- Enciclopédia: conteúdo e questões por tema
alter table public.nodes add column resumo text not null default '',
  add column pegadinhas text not null default '',
  add column questoes jsonb not null default '[]';

-- tipo de erro "desconhecimento"
alter table public.baterias add column desconhecimento int not null default 0;

-- tipo de erro "esquecimento"
alter table public.baterias add column esquecimento int not null default 0;

-- Plano do dia: atividades marcadas uma a uma
alter table public.agenda add column feitos jsonb not null default '[]';

-- Artigos da enciclopédia, um por tag de assunto
create table if not exists public.artigos (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  tag text not null,
  texto text not null default '',
  unique (user_id, tag)
);
alter table public.artigos enable row level security;
grant select, insert, update, delete on public.artigos to authenticated;
create policy "dono" on public.artigos for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
