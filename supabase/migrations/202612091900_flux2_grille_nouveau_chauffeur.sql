-- Tout nouveau chauffeur est classé d'office dans la grille de clôture (Olivier 09/12/2026).
--
-- Arthur Dudur, créé le 08/12, n'avait AUCUNE case cochée dans la grille chauffeur ×
-- assistance (/admin/flux2) : il gardait l'ancien écran « Terminer », qui n'envoie
-- rien à l'assistance. Résultat le 09/12 : 4 missions Touring terminées sans clôture
-- chez Touring (1DAF096, 1AWT940, 1ACA372, 2HDK039).
--
-- Règle : un chauffeur actif qui n'a encore AUCUNE ligne dans la grille reçoit les
-- mêmes cases que les autres chauffeurs, c'est-à-dire les assistances cochées chez
-- TOUS les chauffeurs actifs déjà classés. Aucune liste en dur : la référence suit la grille.
-- Un chauffeur qui a déjà des lignes (même décochées) n'est jamais touché : un choix
-- fait dans la grille reste respecté.
--
-- Déclencheur sur users : couvre toutes les façons de créer un chauffeur (première
-- connexion, demande d'accès, écran Utilisateurs) et le moment où un compte en attente
-- est activé ou reçoit le rôle chauffeur.

create or replace function public.flux2_aligner_chauffeur(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := 0;
begin
  if not exists (
    select 1 from users u
    where u.id = p_user
      and coalesce(u.active, true)
      and (u.role in ('driver', 'chauffeur') or coalesce(u.roles::text[], '{}') && array['driver', 'chauffeur'])
  ) then
    return 0;
  end if;

  if exists (select 1 from flux2_activation where driver_id = p_user) then
    return 0;
  end if;

  with ref as (
    select u.id
    from users u
    where u.id <> p_user
      and coalesce(u.active, true)
      and (u.role in ('driver', 'chauffeur') or coalesce(u.roles::text[], '{}') && array['driver', 'chauffeur'])
      and exists (select 1 from flux2_activation f where f.driver_id = u.id and f.enabled)
  ),
  cles as (
    select f.assistance_key
    from flux2_activation f
    join ref on ref.id = f.driver_id
    where f.enabled
    group by f.assistance_key
    having count(*) = (select count(*) from ref)
  )
  insert into flux2_activation (driver_id, assistance_key, enabled, updated_at)
  select p_user, assistance_key, true, now() from cles
  on conflict (driver_id, assistance_key) do nothing;

  get diagnostics n = row_count;
  return n;
end
$$;

create or replace function public.flux2_users_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.flux2_aligner_chauffeur(new.id);
  return new;
end
$$;

drop trigger if exists flux2_nouveau_chauffeur on public.users;
create trigger flux2_nouveau_chauffeur
  after insert or update of role, roles, active on public.users
  for each row execute function public.flux2_users_trigger();

grant execute on function public.flux2_aligner_chauffeur(uuid) to service_role;

-- Rattrapage : chauffeurs actifs encore absents de la grille (Arthur Dudur ; le compte
-- d'essai « Essai Sam (test) » suit la même règle).
select public.flux2_aligner_chauffeur(u.id)
from public.users u
where coalesce(u.active, true)
  and (u.role in ('driver', 'chauffeur') or coalesce(u.roles::text[], '{}') && array['driver', 'chauffeur'])
  and not exists (select 1 from public.flux2_activation f where f.driver_id = u.id);

notify pgrst, 'reload schema';
