-- Olivier 08/12/2026 : « une fiche en EDF ne doit pas apparaître dans la liste des “À facturer” ».
-- La sortie par « Restituer » le respectait déjà (exitParcNow), mais d'autres chemins remettaient la fiche « à facturer »
-- alors que son état de frais était parti (sortie vers le Domaine, fiche rouverte, renvoi d'un état de frais corrigé) :
-- Seat Ibiza …05913 (EDF-2026-0111), Mercedes 2GJF473 (EDF-2026-0158), HD298WD (EDF-2026-0157).
-- Règle unique, pour tous les chemins : une fiche principale qui passe « à facturer » alors que son dossier de saisie
-- a un état de frais envoyé (ef_envoye, justinvoice, facture) est terminée, facturée par cet état de frais.
CREATE OR REPLACE FUNCTION mission_a_facturer_sauf_ef() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'to_invoice' AND NOT COALESCE(NEW.dossier_leg, false)
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'to_invoice')
     AND EXISTS (SELECT 1 FROM saisie_dossiers s WHERE s.mission_id = NEW.id AND s.state IN ('ef_envoye', 'justinvoice', 'facture')) THEN
    NEW.status := 'completed';
    NEW.invoice_notes := COALESCE(NULLIF(NEW.invoice_notes, ''), 'Facturé par l’état de frais déjà envoyé');
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_mission_a_facturer_sauf_ef ON incoming_missions;
CREATE TRIGGER trg_mission_a_facturer_sauf_ef
  BEFORE INSERT OR UPDATE OF status ON incoming_missions
  FOR EACH ROW EXECUTE FUNCTION mission_a_facturer_sauf_ef();

notify pgrst, 'reload schema';
