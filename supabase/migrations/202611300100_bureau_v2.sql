-- Refonte du bureau (Olivier 29/11/2026, « vas-y pour le changement complet pour la vue de moi et Jona ») :
-- dossier revu, fourrière en cartes, puis bureau sans menu latéral. Réservé à Olivier Herman, Mobi et Jona
-- jusqu'à son accord ; les autres gardent les écrans actuels. Maquette : https://claude.ai/artifact/LBVfTqq1NZH3jJXQGMu99c
INSERT INTO public.feature_flags (key, mode, label, pilot_user_ids)
VALUES ('bureau_v2', 'off', 'Bureau revu « Vice » : dossier, fourrière, sans menu latéral (essai Olivier, Mobi, Jona)',
        ARRAY['fd345b74-539b-466b-9b64-19d168f561d4', '29df3445-f452-4ebc-a7bb-c16a8377289b', 'eda29707-c9c7-47b5-ab21-084ea22201bc']::uuid[])
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
