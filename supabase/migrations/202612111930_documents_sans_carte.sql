-- Chauffeur sans carte de conducteur (tachygraphe) : il le déclare au lieu de la photographier, et le bureau
-- est prévenu pour faire le nécessaire (Olivier 11/12/2026). La ligne garde une échéance vide.
alter table public.driver_documents add column if not exists absent boolean not null default false;
grant all on public.driver_documents to service_role;
notify pgrst, 'reload schema';
