-- Écrans obligatoires à l'ouverture de l'app (Olivier 11/12/2026) :
--  1. « Choisis ton code de signature » pour qui n'a pas de code ;
--  2. « Complète tes documents » pour ceux qui conduisent : carte d'identité, permis (échéance, sélection
--     médicale en colonne 11, CAP « 95(...) » en colonne 12) et carte de conducteur, lus sur photo.
-- Départ lundi 14/12/2026 à 9 h (Bruxelles) ; bouton « Plus tard » pendant 7 jours ; pilotes avant le départ.

insert into public.app_settings (key, value, updated_at) values
  ('obligations_ouverture', '{"debut":"2026-12-14T08:00:00Z","plus_tard_jours":7,"pilotes":["29df3445-f452-4ebc-a7bb-c16a8377289b","2a39dc25-c40a-441b-a21c-33f872476931"],"exclus":["b6630a88-8fdf-490a-9bd2-9b4d6507f128"]}', now()),
  ('documents_echeance_destinataires', '["mobi@verviersdepannage.be"]', now())
on conflict (key) do nothing;

alter table public.driver_documents
  add column if not exists categories text[],
  add column if not exists numero     text,
  add column if not exists lecture    jsonb;

-- Le type de document : ajout du CAP (code 95), lu sur le permis.
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.driver_documents'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%doc_type%'
  loop
    execute format('alter table public.driver_documents drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.driver_documents
  add constraint driver_documents_doc_type_check
  check (doc_type in ('id_card', 'driving_license', 'driver_card', 'medical', 'cap'));

grant all on public.driver_documents to service_role;

notify pgrst, 'reload schema';
