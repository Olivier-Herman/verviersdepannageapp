-- ============================================================
-- 202612011700_digibox_cle_une_tache_par_vehicule
-- ============================================================
-- Olivier 01/12/2026 (« Clés à récupérer en digibox ») : « on a un souci ici avec du doublon mais aussi que lorsque
-- le véhicule a été relivré, il n'y a plus lieu d'indiquer un emplacement de clé ».
--
-- 1. Doublons : une fiche de relivraison ou de gardiennage recopie l'emplacement de la clé de sa fiche de départ ;
--    le déclencheur y voyait une nouvelle clé en digibox et ouvrait une 2e (3e…) tâche pour la même clé.
--    → une seule tâche ouverte par véhicule (dossier = fiche de départ + toutes ses fiches filles).
-- 2. Véhicule parti : la clé part avec lui, mais personne ne touche l'emplacement → la tâche restait ouverte.
--    → la tâche se ferme quand le véhicule quitte le parc (relivraison terminée, restitution, sortie…).
--    Ne sont PAS des sorties : 'adresse_relivraison' (gardiennage arrêté, véhicule encore là), 'facturation'
--    (coupure de facturation du gardiennage), 'levee_saisie' (le véhicule attend sa restitution).
-- 3. La clé sort de digibox sur une fiche → la tâche du dossier entier se ferme.
-- ============================================================

-- Toutes les fiches du dossier d'une fiche : remonte à la fiche de départ, puis redescend.
CREATE OR REPLACE FUNCTION public.dossier_fiche_ids(p_id uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT id, parent_mission_id, 0 AS d FROM public.incoming_missions WHERE id = p_id
    UNION ALL
    SELECT m.id, m.parent_mission_id, up.d + 1 FROM public.incoming_missions m JOIN up ON m.id = up.parent_mission_id WHERE up.d < 20
  ), root AS (
    SELECT id FROM up ORDER BY d DESC LIMIT 1
  ), down AS (
    SELECT id, 0 AS d FROM root
    UNION ALL
    SELECT m.id, down.d + 1 FROM public.incoming_missions m JOIN down ON m.parent_mission_id = down.id WHERE down.d < 20
  )
  SELECT id FROM down UNION SELECT p_id
$$;

CREATE OR REPLACE FUNCTION public.digibox_key_task() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key_location LIKE 'digibox%' AND (TG_OP = 'INSERT' OR OLD.key_location IS DISTINCT FROM NEW.key_location) THEN
    -- Une seule tâche ouverte par véhicule : une fiche fille qui hérite de la clé n'en ouvre pas une autre.
    IF EXISTS (SELECT 1 FROM public.process_runs pr
                WHERE pr.process_key = 'digibox_key' AND pr.status = 'todo' AND pr.mission_id <> NEW.id
                  AND pr.mission_id IN (SELECT public.dossier_fiche_ids(NEW.id))) THEN
      RETURN NEW;
    END IF;
    INSERT INTO public.process_runs (mission_id, process_key, status, answers, started_at, updated_at, completed_at)
    VALUES (NEW.id, 'digibox_key', 'todo', jsonb_build_object('from', NEW.key_location), now(), now(), NULL)
    ON CONFLICT (mission_id, process_key) DO UPDATE
      SET status = 'todo', answers = jsonb_build_object('from', NEW.key_location), started_at = now(), updated_at = now(), completed_at = NULL;
  ELSIF TG_OP = 'UPDATE' AND OLD.key_location LIKE 'digibox%' AND (NEW.key_location IS NULL OR NEW.key_location NOT LIKE 'digibox%') THEN
    UPDATE public.process_runs
       SET status = 'done', completed_at = now(), updated_at = now(),
           answers = answers || jsonb_build_object('to', NEW.key_location, 'hook', NEW.saisie_key_hook)
     WHERE process_key = 'digibox_key' AND status <> 'done'
       AND mission_id IN (SELECT public.dossier_fiche_ids(NEW.id));
  END IF;
  RETURN NEW;
END;
$$;

-- Le véhicule quitte le parc : la clé part avec lui, la tâche du dossier se ferme.
CREATE OR REPLACE FUNCTION public.digibox_key_task_sortie() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.parc_exit_at IS NOT NULL AND OLD.parc_exit_at IS NULL
        AND COALESCE(NEW.parc_exit_reason, '') NOT IN ('adresse_relivraison', 'facturation', 'levee_saisie'))
     OR (NEW.mission_type IN ('relivraison', 'REL') AND NEW.status IN ('completed', 'to_invoice', 'invoiced')
        AND OLD.status IS DISTINCT FROM NEW.status AND COALESCE(OLD.status, '') NOT IN ('completed', 'to_invoice', 'invoiced')) THEN
    UPDATE public.process_runs
       SET status = 'done', completed_at = now(), updated_at = now(),
           answers = answers || jsonb_build_object('to', 'sortie')
     WHERE process_key = 'digibox_key' AND status = 'todo'
       AND mission_id IN (SELECT public.dossier_fiche_ids(NEW.id));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_digibox_key_task_sortie ON public.incoming_missions;
CREATE TRIGGER trg_digibox_key_task_sortie
  AFTER UPDATE OF status, parc_exit_at ON public.incoming_missions
  FOR EACH ROW EXECUTE FUNCTION public.digibox_key_task_sortie();

GRANT EXECUTE ON FUNCTION public.dossier_fiche_ids(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
