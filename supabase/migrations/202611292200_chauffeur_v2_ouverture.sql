-- Espace chauffeur « Vice » ouvert à tous les chauffeurs le 30/11/2026 à 8 h (heure de Bruxelles = 07:00 UTC en hiver)
-- (Olivier 29/11/2026 : « on ouvre cet affichage à tout le monde à partir de demain 8 h »).
-- Mode « all » + date d'application future : jusqu'à cette heure, seuls les pilotes (Franck, Olivier Herman, Mobi) le voient ;
-- ensuite tout le monde, sans autre intervention (règle dans src/lib/feature-flags.ts, isPreviewOn).
-- Retour arrière : UPDATE feature_flags SET mode = 'off', applies_from = NULL WHERE key = 'chauffeur_v2';
UPDATE public.feature_flags
   SET mode = 'all', applies_from = '2026-11-30T07:00:00+00:00', updated_at = now()
 WHERE key = 'chauffeur_v2';

NOTIFY pgrst, 'reload schema';
