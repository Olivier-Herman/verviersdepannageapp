-- N° de dossier des fiches police (ACC-…, SAISIE-…, MG-…) : jusqu'ici le n° du ticket créé dans l'ERP.
-- Olivier 08/12/2026 : plus de ticket ERP par mission → compteur propre à VD Soft, même format,
-- au-dessus de tous les n° déjà attribués (plus grand le 08/12/2026 : 8787) → aucun doublon.
CREATE SEQUENCE IF NOT EXISTS police_dossier_seq START WITH 9000;

CREATE OR REPLACE FUNCTION next_police_dossier() RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT nextval('police_dossier_seq');
$$;

GRANT USAGE, SELECT ON SEQUENCE police_dossier_seq TO service_role;
GRANT EXECUTE ON FUNCTION next_police_dossier() TO service_role;
REVOKE EXECUTE ON FUNCTION next_police_dossier() FROM anon, authenticated;

notify pgrst, 'reload schema';
