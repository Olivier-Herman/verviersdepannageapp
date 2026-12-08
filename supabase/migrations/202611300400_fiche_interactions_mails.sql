-- Mails rattachés aux fiches (Olivier 30/11/2026 : « dès qu'un mail est détecté concernant le véhicule ou le dossier,
-- il viendrait s'attacher dans la fiche »). Un mail = une interaction de type « email » par fiche concernée.
alter table fiche_interactions add column if not exists mail_id      text;        -- internetMessageId (même mail dans plusieurs boîtes = un seul)
alter table fiche_interactions add column if not exists mail_link    text;        -- lien Outlook du mail
alter table fiche_interactions add column if not exists mail_subject text;
alter table fiche_interactions add column if not exists mail_box     text;        -- boîte où il a été vu
alter table fiche_interactions add column if not exists mail_match   text;        -- ce qui l'a rattaché (plaque, n° de dossier, n° de PV)
-- Index complet (pas partiel) pour que l’upsert « on conflict (mission_id, mail_id) » le trouve ; les NULL restent distincts.
create unique index if not exists uq_fiche_interactions_mail on fiche_interactions(mission_id, mail_id);
grant all on fiche_interactions to service_role;
notify pgrst, 'reload schema';
