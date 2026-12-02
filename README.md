# alexa-x-claude

Poser des questions à Claude depuis Alexa : **« Alexa, demande à Claude… »**.

V1 : une skill Alexa personnalisée en français (mode développement) relaie la question à l'API Claude et lit la réponse, avec relances dans la même conversation.

## Documentation

| Document | Contenu |
|---|---|
| [PRD](docs/01-PRD.md) | Problème, objectifs, exigences, critères de succès |
| [TRD](docs/02-TRD.md) | Architecture, choix techniques, latence, erreurs, sécurité |
| [App Flow](docs/03-APP-FLOW.md) | Parcours vocaux, états de session, intentions |
| [UX vocale](docs/04-UX-VOICE-BRIEF.md) | Ton, messages fixes, consigne système, règles de synthèse vocale |
| [Backend Schema](docs/05-BACKEND-SCHEMA.md) | Attributs de session, modèle d'interaction, configuration, logs |
| [Implementation Plan](docs/06-IMPLEMENTATION-PLAN.md) | Phases, critères de fin, backlog, décisions |
| [Étude — Réponse différée](docs/07-ETUDE-REPONSE-DIFFEREE.md) | Claude réfléchit en arrière-plan et répond plus tard sur l'enceinte : options, architecture, risques |

Point de départ : [Étude de faisabilité — Alexa × Claude](https://claude.ai/artifact/KKUo6mLi8EoVxueMWcC9tD).
