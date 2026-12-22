# Runbook — automatisation ScholarHub

## Ordre de déploiement

1. Vérifier les sauvegardes PostgreSQL et disposer d'un point de restauration.
2. Dans Render, renouveler `SCRAPER_CRON_SECRET` avec une valeur aléatoire d'au moins 32 caractères.
3. Copier exactement la même valeur dans GitHub Actions → Secrets and variables → Actions → `SCRAPER_CRON_SECRET`.
4. Vérifier les variables `DATABASE_URL`, `DIRECT_URL`, `BRAVE_SEARCH_API_KEY`, `GROQ_API_KEY` ou `GEMINI_API_KEY`, `RESEND_API_KEY`, `EMAIL_FROM` et la configuration Firebase.
5. Appliquer la migration Prisma sur la base de production :
   ```bash
   npx prisma migrate deploy
   npx prisma generate
   ```
6. Déployer le backend Render.
7. Vérifier `GET /health` puis ouvrir l'administration et contrôler les statistiques d'automatisation.
8. Fusionner/déployer le frontend admin après le backend.

Ne pas activer les nouveaux workflows planifiés avant que la migration et le backend soient en production : les routes utilisent les nouvelles tables `automation_runs`, `scraper_candidates` et `notification_deliveries`.

## Planification GitHub Actions (UTC = heure du Burkina Faso)

| Workflow | Heure | Fonction |
|---|---:|---|
| Daily Scholarship Scraper | 03:17 | Découverte, extraction et publication/revue |
| Archive Expired Scholarships | 04:23 | Désactivation des bourses expirées |
| Daily Notification Jobs | 08:17 | Rappels de deadline |
| Daily Notification Jobs | 09:19 | Nouvelles bourses ciblées |
| Daily Notification Jobs | 20:23 | Rappel du soir |

Chaque workflow peut aussi être lancé manuellement depuis l'onglet Actions.

## Suivi et diagnostic

- Scraper : `POST /api/admin/scraper/cron` puis polling de `GET /api/admin/scraper/cron/status?runId=<id>`.
- Notifications : endpoints `POST /api/admin/scraper/cron/notifications/deadlines`, `/new-scholarships`, `/evening`, puis `GET /api/admin/scraper/cron/job-status?runId=<id>`.
- Les endpoints cron exigent l'en-tête `x-scraper-cron-secret`.
- Les runs sont conservés dans `automation_runs`; les candidats dans `scraper_candidates`; les livraisons dans `notification_deliveries`.
- Les fiches scrapées contiennent `extractionEvidence` : citations extraites pour les champs clés, URL et titre de la page officielle. Une citation n'est marquée vérifiée que si elle est retrouvée dans le texte récupéré. La publication automatique exige des preuves vérifiées pour tous les champs essentiels et les valeurs optionnelles renseignées ; sinon la fiche reste en revue humaine.
- Les workflows de scraping, d'archivage et de notifications créent ou mettent à jour une issue GitHub `[ScholarHub] Échec automatisation — ...` en cas d'échec. Consulter cette issue et le lien de run pour diagnostiquer.
- Une livraison en échec peut être relancée : une clé déjà marquée SENT ne sera pas renvoyée, une clé FAILED peut être reprise.
- Un verrou RUNNING abandonné est automatiquement libéré après 90 minutes pour le scraper et 2 heures pour les autres jobs.

## Retour arrière

Ne pas supprimer les tables de migration lors d'un rollback applicatif. Revenir à la version backend précédente seulement après avoir vérifié qu'elle tolère la présence des nouvelles tables et colonnes. Les données du registre et des livraisons doivent être conservées.
