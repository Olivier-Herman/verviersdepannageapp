-- Accès « Domaine et ventes » (Olivier 29/11/2026 : « il peut ouvrir », Jona) : ouvre l'écran Domaine et la mise en vente
-- des véhicules abandonnés sans donner l'administration. La facture du trimestre au Domaine reste au superadmin.
INSERT INTO public.modules (id, label, description, icon, sort_order, active)
VALUES ('domaine', 'Domaine et ventes', 'Écran Domaine (remises, registre) et mise en vente des véhicules abandonnés', '🏛️', 95, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_modules (user_id, module_id, granted, granted_by, granted_at)
SELECT 'eda29707-c9c7-47b5-ab21-084ea22201bc', 'domaine', true, 'fd345b74-539b-466b-9b64-19d168f561d4', now()
WHERE NOT EXISTS (SELECT 1 FROM public.user_modules WHERE user_id = 'eda29707-c9c7-47b5-ab21-084ea22201bc' AND module_id = 'domaine');

NOTIFY pgrst, 'reload schema';
