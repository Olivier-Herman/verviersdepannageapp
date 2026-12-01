-- Adresse de relivraison retirée : la période de gardiennage fermée par cette adresse est ROUVERTE, au lieu d'en ouvrir
-- une seconde à partir du jour du retrait (Olivier 01/12/2026, dossier 10225900 / 1YAT978 : « il ne faut qu'une seule
-- ligne de gardiennage »). L'adresse de RX Counotte encodée le 12/11 avait fermé le gardiennage ; le courtier l'a annulée
-- le 23/11 (expertise chez nous) : un nouveau gardiennage partait du 23/11 et les 11 nuits du 12 au 23/11 n'étaient
-- facturées nulle part. Même logique que la case « relivraison en attente » (21/10/2026). Une période déjà facturée
-- n'est jamais rouverte : une nouvelle s'ouvre alors, comme avant.
CREATE OR REPLACE FUNCTION dossier_gardiennage_redelivery_stop() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_old_real boolean;
  v_new_real boolean;
  v_open uuid;
BEGIN
  BEGIN
    IF TG_OP <> 'UPDATE' OR NEW.dossier_leg THEN RETURN NEW; END IF;
    v_old_real := NOT dossier_is_depot_address(OLD.redelivery_address);
    v_new_real := NOT dossier_is_depot_address(NEW.redelivery_address);

    -- a) la case « relivraison en attente » change
    IF NEW.redelivery_wait IS DISTINCT FROM OLD.redelivery_wait AND NEW.status = 'parked' THEN
      IF NEW.redelivery_wait THEN
        -- en attente : le volet fermé par l'adresse se rouvre (le gardiennage reprend depuis l'entrée)
        UPDATE incoming_missions SET parc_exit_at = NULL, parc_exit_reason = NULL, updated_at = now()
          WHERE dossier_leg AND parc_exit_reason = 'adresse_relivraison'
            AND (parent_mission_id = NEW.id OR parc_origin_mission_id = NEW.id);
      ELSIF v_new_real THEN
        -- plus en attente, adresse réelle connue : le gardiennage s'arrête maintenant
        NEW.redelivery_known_at := COALESCE(NEW.redelivery_known_at, now());
        UPDATE incoming_missions SET parc_exit_at = now(), parc_exit_reason = 'adresse_relivraison', updated_at = now()
          WHERE dossier_leg AND parc_exit_at IS NULL
            AND (parent_mission_id = NEW.id OR parc_origin_mission_id = NEW.id);
      END IF;
    END IF;

    -- b) l'adresse change (règle du 22/09, sauf relivraison en attente)
    IF NEW.redelivery_address IS DISTINCT FROM OLD.redelivery_address THEN
      IF v_new_real AND NOT v_old_real THEN
        NEW.redelivery_known_at := now();
        IF NEW.status = 'parked' AND NOT NEW.redelivery_wait THEN
          UPDATE incoming_missions
            SET parc_exit_at = now(), parc_exit_reason = 'adresse_relivraison', updated_at = now()
            WHERE dossier_leg AND parc_exit_at IS NULL
              AND (parent_mission_id = NEW.id OR parc_origin_mission_id = NEW.id);
        END IF;
      ELSIF v_old_real AND NOT v_new_real THEN
        NEW.redelivery_known_at := NULL;
        IF NEW.status = 'parked' THEN
          SELECT id INTO v_open FROM incoming_missions
            WHERE dossier_leg AND parc_exit_at IS NULL AND (parent_mission_id = NEW.id OR parc_origin_mission_id = NEW.id) LIMIT 1;
          IF v_open IS NULL THEN
            -- la période fermée par l'adresse reprend (même fiche, depuis l'entrée), si elle n'est pas facturée
            UPDATE incoming_missions SET parc_exit_at = NULL, parc_exit_reason = NULL, updated_at = now()
              WHERE id = (SELECT id FROM incoming_missions
                           WHERE dossier_leg AND parc_exit_reason = 'adresse_relivraison' AND status = 'gardiennage'
                             AND invoice_number IS NULL AND invoiced_at IS NULL
                             AND (parent_mission_id = NEW.id OR parc_origin_mission_id = NEW.id)
                           ORDER BY parked_at DESC LIMIT 1)
              RETURNING id INTO v_open;
          END IF;
          IF v_open IS NULL THEN
            PERFORM dossier_gardiennage_open(NEW.id, now());
          END IF;
        END IF;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[dossier_gardiennage_redelivery_stop] mission % : %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;

notify pgrst, 'reload schema';
