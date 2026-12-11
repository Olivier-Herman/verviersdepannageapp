-- Toute nouvelle assistance est cochée d'office pour tous les chauffeurs (Olivier 09/12/2026 : « il faut les
-- cocher sur tout »).
--
-- Une source ajoutée au catalogue (ou réactivée) n'était cochée chez personne : les chauffeurs gardaient
-- l'ancien écran de fin pour elle, sans clôture chez l'assistance. Désormais, elle est cochée pour chaque
-- chauffeur actif dès son ajout.
--
-- Mêmes exclusions que la grille (src/app/api/admin/flux2/route.ts, EXCLUDED) : Allianz (= Mondial),
-- « unknown », les garages partenaires générés (garage_*) et les appels police, qui gardent leurs écrans.
-- ⚠️ Si la liste EXCLUDED change dans le code, la changer ici aussi.

create or replace function public.flux2_cocher_nouvelle_assistance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not coalesce(new.active, false) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.active, false) then return new; end if;
  if new.key in ('allianz', 'unknown', 'police_mg', 'police_saisie', 'police_accident', 'police_avp', 'police_rodeo')
     or new.key like 'garage\_%' then
    return new;
  end if;

  insert into flux2_activation (driver_id, assistance_key, enabled, updated_at)
  select u.id, new.key, true, now()
  from users u
  where coalesce(u.active, true)
    and (u.role in ('driver', 'chauffeur') or coalesce(u.roles::text[], '{}') && array['driver', 'chauffeur'])
  on conflict (driver_id, assistance_key) do nothing;

  return new;
end
$$;

drop trigger if exists flux2_nouvelle_assistance on public.mission_source_catalog;
create trigger flux2_nouvelle_assistance
  after insert or update of active on public.mission_source_catalog
  for each row execute function public.flux2_cocher_nouvelle_assistance();

notify pgrst, 'reload schema';
