-- Feedback con antibot (2026-12-05). SQL de dashboard: lo ejecuta Jorge en
-- Supabase -> SQL Editor. Spec: docs/superpowers/specs/2026-12-05-feedback-button-design.md
--
-- La tabla NO tiene ninguna política RLS a propósito (default-deny): ni anon ni
-- authenticated pueden leer ni escribir. La única puerta de entrada es la Edge
-- Function submit-feedback, que inserta con la service role tras validar el
-- cuerpo, verificar Turnstile en servidor y aplicar los límites.

create table public.feedback (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  user_id     uuid references auth.users(id) on delete set null,
  rating      smallint not null check (rating between 1 and 5),
  kind        text not null check (kind in ('opinion','bug','suggestion')),
  comment     text check (char_length(comment) <= 1000),
  lang        text check (lang in ('es','en')),
  page        text check (char_length(page) <= 30),   -- 'landing' o la vista de la app
  ip_hash     text not null                           -- sha256(ip + sal secreta), nunca la IP
);

alter table public.feedback enable row level security;   -- y SIN políticas: default-deny

create index feedback_ip_recent   on public.feedback (ip_hash, created_at desc);
create index feedback_user_recent on public.feedback (user_id, created_at desc);

-- Verificación (mismo procedimiento que user_progress/leaderboard): debe
-- devolver 0 filas. Si devuelve alguna, la tabla queda expuesta vía REST.
select * from pg_policies where tablename = 'feedback';
