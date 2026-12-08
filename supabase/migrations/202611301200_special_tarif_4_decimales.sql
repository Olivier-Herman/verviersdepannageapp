-- Tarif spécial saisi en TVAC (Olivier 30/11/2026 : « pas de possibilité d'indiquer le montant TVAC ») : le HTVA est
-- TVAC / 1,21 gardé sur 4 décimales, comme les forfaits négociés (total_tvac_exact), pour que HTVA × 1,21 redonne
-- exactement le TVAC convenu (125,00 et pas 125,01). Élargissement seulement : aucune valeur existante ne change.
alter table public.incoming_missions alter column special_tarif_htva type numeric(12,4);
notify pgrst, 'reload schema';
