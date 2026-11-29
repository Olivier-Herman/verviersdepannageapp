-- Espace chauffeur « Vice » (Olivier 29/11/2026) : les nouveautés de l'app chauffeur (écrans revus,
-- barre d'étapes, écran « Mission réussie », menu du bas…) sont d'abord réservées à Franck,
-- Olivier Herman et Mobi. Les autres chauffeurs gardent les écrans actuels jusqu'au « ok » d'Olivier.
-- (Le style Vice lui-même suit le mode sombre de chaque téléphone, pas cette préversion.)
INSERT INTO public.feature_flags (key, mode, label, pilot_user_ids)
VALUES ('chauffeur_v2', 'off', 'Espace chauffeur revu « Vice » (essai Franck, Olivier, Mobi)',
        ARRAY['de9a37aa-41b5-4a56-894b-cc304f601d1a', 'fd345b74-539b-466b-9b64-19d168f561d4', '29df3445-f452-4ebc-a7bb-c16a8377289b']::uuid[])
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
