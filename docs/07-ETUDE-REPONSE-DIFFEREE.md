# Étude — Réponse différée (« Claude réfléchit et te répond sur l'enceinte »)

| | |
|---|---|
| **Statut** | Étude v0.1 — à valider par un spike sur appareils |
| **Date** | 02/12/2026 |
| **Auteur** | Evans |
| **Suite de** | [Résultats du spike](spike-results.md) · [Implementation Plan, backlog n° 2](06-IMPLEMENTATION-PLAN.md#après-la-v1-backlog) |
| **Découpage** | [Issues GitHub, jalon « Réponse différée »](https://github.com/ESdtn/alexa-x-claude/milestone/1) · [epic](https://github.com/ESdtn/alexa-x-claude/issues/20) |

## 1. Résumé

**Besoin.** Aujourd'hui toute question reçoit une réponse courte en moins de 8 secondes, la limite d'Alexa. On veut que Claude juge lui-même la question. Si elle est simple, il répond tout de suite, comme aujourd'hui. Si elle demande de la réflexion, il le dit, la conversation s'arrête, et la réponse est lue sur l'enceinte dès qu'elle est prête.

**Recommandation.** Trois briques :

1. **Triage dans l'appel actuel** : Haiku 5.5 reçoit un outil `reflechir`. Soit il répond directement, soit il appelle l'outil. Un seul appel, pas de latence ajoutée sur le chemin rapide.
2. **Réflexion en arrière-plan** : une seconde Lambda (« worker ») interroge un modèle plus fort (Sonnet 5.5, réflexion adaptative), sans la limite des 8 secondes.
3. **Diffusion par l'interface AudioPlayer** : la skill annonce « je réfléchis », ferme la session et lance un son d'attente. Quand la réponse est prête, elle est convertie en audio (Amazon Polly) et mise à la suite du son d'attente. Elle sort sur l'enceinte qui a posé la question, sans réglage dans l'application Alexa et sans service tiers.

**Ce que ça change par rapport au cadrage.** Le backlog prévoyait une annonce via Voice Monkey. L'étude recommande AudioPlayer à la place, et garde Voice Monkey comme repli (§ 3).

**Risque principal.** AudioPlayer n'a jamais été testé sur nos appareils. Sur Sonos, des retours d'utilisateurs anciens (2017-2021) signalent un support incomplet. Un spike de 2 à 3 heures doit trancher avant tout développement (§ 9).

## 2. Contraintes de la plateforme

| Contrainte | Conséquence |
|---|---|
| Une skill doit répondre en 8 secondes environ | Une réflexion longue ne tient pas dans le tour de parole |
| Une skill ne peut pas prendre la parole d'elle-même | Il n'existe pas d'API « dis ceci sur cette enceinte maintenant » pour une skill personnalisée |
| Une Lambda Node.js est gelée dès qu'elle a répondu | Le travail long doit partir dans une autre exécution (appel asynchrone) |
| Le TRD interdit de stocker questions et réponses | La réponse différée impose un stockage temporaire : décision à prendre (§ 7) |
| Alexa+ est en accès anticipé en France depuis le 26/05/2026, pas sur les appareils tiers | Le comportement des skills sous Alexa+ reste à vérifier sur l'Echo Dot ; la Sonos Arc reste sur Alexa classique |

## 3. Comment faire parler l'enceinte plus tard : options comparées

| Option | Parle toute seule ? | Sur l'enceinte qui a demandé ? | Voix | Réglage par l'utilisateur | Verdict |
|---|---|---|---|---|---|
| **A. AudioPlayer, file d'attente** : son d'attente, puis la réponse en MP3 mise à la suite | Oui | Oui | Polly | Aucun | **Recommandée** |
| **A′. AudioPlayer, flux unique** : une seule URL qui diffuse l'attente puis la réponse | Oui | Oui | Polly | Aucun | Variante si les événements de lecture manquent (Sonos) |
| **B. Routine + déclencheur virtuel** (Voice Monkey, ou skill Smart Home maison) | Oui | Non : enceinte fixée dans la routine | Alexa | Une routine par enceinte dans l'app Alexa | Repli si A échoue |
| **C. Rappel** (Reminders API) | Oui, lu deux fois après une tonalité | Oui | Alexa | Autorisation « rappels » | Écartée |
| **D. Notification** (Proactive Events API) | Non : simple indicateur, il faut demander ses notifications | Toutes | Alexa | Activer les notifications de la skill | Écartée comme canal principal |
| **E. Garder la session ouverte** (réponse progressive, relances) | — | Oui | Alexa | Aucun | Ne dépasse pas 8 secondes |
| **F. API non officielles** (cookies du compte Amazon) | Oui | Au choix | Alexa | Lourde | Écartée : fragile, hors conditions d'utilisation |

**Pourquoi A.** C'est la seule option qui coche tout : la réponse arrive seule, sur la bonne enceinte, sans réglage, avec des API officielles. Son défaut : la réponse longue est dite par une voix Polly, pas par la voix d'Alexa.

**Pourquoi pas C.** La documentation est nette : un rappel ne peut être créé que pendant la session, donc avant de connaître la réponse. Il faudrait créer un rappel « vide » puis le modifier hors session. Le rappel est précédé d'une tonalité, annoncé par « Voici votre rappel » et répété deux fois. C'est un détournement de la fonction.

**Pourquoi pas D.** Seuls des modèles de phrase prédéfinis sont permis (par exemple « Vous avez 1 nouveau message de Claude »), pas de texte libre. D'après le fonctionnement connu de la plateforme, la notification allume l'anneau de l'enceinte sans être lue ; la documentation relue ne le précise pas. Elle peut servir plus tard de filet de sécurité.

**À propos de B.** Voice Monkey reste utile pour l'autre objectif du projet (annonces de Claude Code). Pour la réponse différée, il ajoute un service tiers par lequel passe le texte, et une routine à créer pour chaque enceinte. La possibilité de cibler la Sonos Arc depuis une routine n'est pas vérifiée.

## 4. Solution recommandée

### 4.1 Parcours

```mermaid
sequenceDiagram
    actor U as Utilisateur
    participant A as Alexa
    participant S as Lambda skill
    participant W as Lambda worker
    participant C as API Claude
    U->>A: « Alexa, demande à Claude de comparer… »
    A->>S: IntentRequest
    S->>C: Haiku 5.5 + outil reflechir
    C-->>S: appel de l'outil (annonce)
    S->>W: appel asynchrone (jobId)
    S-->>A: « Ça mérite réflexion… » + Play(attente) + fin de session
    A-->>U: annonce, puis son d'attente
    W->>C: Sonnet 5.5, réflexion adaptative
    C-->>W: réponse
    W->>W: Polly → MP3 sur S3, job PRÊT
    A->>S: PlaybackNearlyFinished (jeton du job)
    S-->>A: Play(réponse, à la suite)
    A-->>U: la réponse est lue
```

### 4.2 Triage : qui décide ?

- **Un seul appel.** Haiku 5.5 garde sa consigne actuelle, plus un outil `reflechir(annonce, raison)`. S'il répond en texte, c'est le chemin rapide, inchangé. S'il appelle l'outil (`stop_reason: "tool_use"`), on passe en différé. L'appel d'outil ne produit que quelques tokens : la décision arrive vite.
- **L'annonce vient de Claude.** Le champ `annonce` contient la phrase dite à l'utilisateur, 20 mots au plus. Exemple : « Comparer ces deux régimes mérite un peu de réflexion. Je te réponds dans un instant. »
- **Critères donnés à Haiku** : comparaison détaillée, raisonnement en plusieurs étapes, calcul complexe, demande de plan ou de synthèse, et plus tard besoin d'informations récentes. Tout le reste reçoit une réponse directe.
- **Demande explicite.** Une intention `AskReflechisIntent` (« réfléchis à… », « prends ton temps pour… ») court-circuite le triage.
- **Bascule sur délai.** Si Haiku n'a pas répondu après 4,5 secondes environ, ou si l'API renvoie une erreur passagère sans temps pour réessayer, on passe en différé au lieu de dire « Claude met trop de temps ». Le différé sert aussi de filet de sécurité.
- **`tool_choice` reste sur `auto`.** Le triage doit être mesuré sur un jeu de questions avant d'être activé (§ 9).

### 4.3 Worker : la réflexion

- **Déclenchement** : la Lambda skill crée le job dans DynamoDB puis appelle le worker en asynchrone (`InvocationType: Event`).
- **Modèle** : `claude-sonnet-5-5`, réflexion adaptative (activée par défaut), effort `medium` au départ, réglable par variable d'environnement. `claude-opus-5-5` est une option pour les questions les plus dures.
- **Consigne** : la même base vocale, avec une réponse plus longue (120 à 150 mots, soit environ une minute de parole).
- **Durée** : délai de la Lambda à 120 secondes, nouvelles tentatives avec attente croissante sur les erreurs passagères.
- **Synthèse vocale** : Amazon Polly, voix française neuronale (Léa ou Rémi), MP3 déposé sur S3, lu par une URL signée à durée courte.
- **Fin** : le job passe à `PRET` (ou `ERREUR`) avec le texte et l'emplacement de l'audio.

### 4.4 Diffusion : la file d'attente AudioPlayer

1. La réponse du tour contient l'annonce (voix d'Alexa), `AudioPlayer.Play` sur un son d'attente de 3 secondes, et `shouldEndSession: true`. Le jeton du flux porte l'identifiant du job et un numéro d'ordre, aucune donnée personnelle.
2. Quand l'enceinte est prête à recevoir le flux suivant, Alexa envoie `PlaybackNearlyFinished`. C'est la seule requête AudioPlayer (avec `PlaybackFailed`) à laquelle la skill peut répondre par un nouveau `Play`.
3. La skill lit le job. S'il est prêt, elle met la réponse à la suite (`ENQUEUE`, avec `expectedPreviousToken`). Sinon elle remet un son d'attente. Elle peut patienter 2 secondes avant de répondre pour ne pas rater une réponse sur le point d'arriver.
4. Après 90 secondes sans réponse, elle met à la suite un message préenregistré : « Ça prend plus de temps que prévu. Dis : Alexa, demande à Claude ma réponse. »

Retard attendu entre « réponse prête » et « réponse lue » : de 0 à 6 secondes selon l'instant où tombe l'événement. C'est une estimation, le spike doit la mesurer.

### 4.5 Reprendre la main à la voix

| Ce que dit l'utilisateur | Effet |
|---|---|
| « Alexa, stop » pendant l'attente ou la lecture | La lecture s'arrête. Le job continue, la réponse reste disponible 24 heures |
| « Alexa, demande à Claude ma réponse » | Réponse prête : lue par la voix d'Alexa, session ouverte pour une relance. En cours : « Je réfléchis encore », l'attente reprend. Rien : « Je n'ai pas de réponse en attente » |
| « Alexa, reprends » ou « Alexa, recommence » | Relit la dernière réponse audio |
| Une autre demande à Alexa pendant l'attente | Alexa met la lecture en pause puis la reprend |

### 4.6 Replis

- **Enceinte sans AudioPlayer** (la requête l'indique dans `supportedInterfaces`) : mode « retrait ». Claude dit « Ça mérite réflexion. Redemande-moi ta réponse dans une minute », et l'utilisateur dit « Alexa, demande à Claude ma réponse ».
- **Événements de lecture absents ou irréguliers** : variante A′, un flux unique servi par une URL de fonction Lambda en mode streaming (jusqu'à 15 minutes), qui envoie l'attente au rythme réel puis la réponse.
- **Si rien ne marche sur la Sonos Arc** : option B pour cette enceinte, ou mode « retrait ».

## 5. Architecture et données

| Ressource | Rôle | Nouveau ? |
|---|---|---|
| Lambda `skill` | Tour de parole, triage, requêtes AudioPlayer. Délai 8 s | Existe (à étendre) |
| Lambda `worker` | Appel au modèle fort, Polly, écriture du résultat. Délai 120 s | Nouveau |
| Table DynamoDB `jobs` | Un élément par question différée, expiration automatique | Nouveau |
| Compartiment S3 `audio` | MP3 des réponses (supprimés après 1 jour) et sons fixes (attente, erreur, délai dépassé) | Nouveau |
| Amazon Polly | Synthèse vocale de la réponse | Nouveau |
| SSM | Clé API Claude, lue aussi par le worker | Existe |

Élément `jobs` : `userId` (clé de partition), `jobId` (clé de tri, ULID), `etat` (`EN_COURS`, `PRET`, `ERREUR`), `question`, `reponseTexte`, `audioKey`, `deviceId`, `creeLe`, `pretLe`, `expireLe` (TTL), `route` (`outil`, `explicite`, `delai`), `modele`, `usage`.

Droits IAM, au plus juste : la Lambda `skill` peut appeler le worker, lire et écrire `jobs`, signer les URL S3 ; le worker peut lire la clé SSM, appeler Polly, écrire dans S3 et dans `jobs`.

Modèle d'interaction : interface `AUDIO_PLAYER` activée, intentions `AMAZON.PauseIntent` et `AMAZON.ResumeIntent` (exigées avec AudioPlayer), `AMAZON.StartOverIntent`, `AMAZON.RepeatIntent`, `GetAnswerIntent` (« ma réponse », « tu as trouvé »), `AskReflechisIntent`.

## 6. Coûts estimés

| Poste | Hypothèse | Coût par question |
|---|---|---|
| Triage Haiku 5.5 (0,10 $ / 0,50 $ par million de tokens) | ≈ 400 tokens en entrée, 30 à 110 en sortie | ≈ 0,0001 $ |
| Réponse différée Sonnet 5.5 (2 $ / 10 $) | ≈ 500 en entrée, ≈ 2 000 en sortie, réflexion comprise | ≈ 0,02 $ |
| Même réponse avec Opus 5.5 (4 $ / 20 $) | Idem | ≈ 0,04 $ |
| Polly, voix neuronale | ≈ 800 caractères, 16 à 19 $ par million selon la source | ≈ 0,015 $ |
| Lambda, DynamoDB, S3 | Usage domestique | Négligeable |

Une réponse différée coûte donc 3 à 4 centimes, contre un centième de centime environ pour une réponse rapide. À 10 réponses différées par jour, le budget reste autour de 10 $ par mois. Les volumes de tokens sont des hypothèses à mesurer. La recherche web, si elle est ajoutée, est facturée en plus et gonfle les tokens en entrée ; son tarif n'a pas été vérifié.

## 7. Décisions à prendre

| # | Décision | Proposition |
|---|---|---|
| D1 | Stocker temporairement question et réponse, contre la règle actuelle du TRD | Oui, 24 heures, suppression automatique, toujours rien dans les logs |
| D2 | Voix de la réponse différée | Polly neuronale ; choisir entre Léa et Rémi à l'oreille pendant le spike |
| D3 | Modèle du worker | Sonnet 5.5, effort `medium` ; Opus 5.5 en option par variable |
| D4 | Durée maximale d'attente avant « redemande-moi plus tard » | 90 secondes |
| D5 | Plafond de réponses différées par jour | 30, puis retour au mode rapide avec un mot d'explication |
| D6 | Recherche web dans le worker | Plus tard, en option : elle change le coût et la durée |

## 8. Risques

| Risque | Probabilité | Parade |
|---|---|---|
| AudioPlayer incomplet sur la Sonos Arc | Moyenne | Spike ; variante A′ ; mode « retrait » |
| Skill mal servie quand Alexa+ est actif sur l'Echo Dot | Inconnue | Spike avec et sans Alexa+ |
| Haiku envoie trop de questions en différé (ou pas assez) | Moyenne | Jeu d'évaluation, critères ajustés, seuil d'acceptation avant activation |
| L'outil de triage ralentit le chemin rapide | Faible | Mesure avant/après avec `bench.sh` |
| Trou ou craquement entre le son d'attente et la réponse | Moyenne | Sons avec fondu ; A′ si gênant |
| La réponse arrive alors que l'utilisateur a lancé de la musique | Faible | La réponse reste disponible par « ma réponse » |
| Rupture de voix entre l'annonce (Alexa) et la réponse (Polly) | Certaine | Assumée ; alternative : faire dire aussi l'annonce par Polly |

## 9. Plan de validation

1. **Spike AudioPlayer** (2 à 3 h, sur la Lambda du spike) : annonce, son d'attente, réponse Polly mise à la suite après 20 secondes simulées. À faire sur l'Echo Dot puis la Sonos Arc, avec et sans Alexa+. Relever les horodatages des événements et le retard réel.
2. **Spike triage** (1 à 2 h) : 40 questions étiquetées « rapide » ou « réflexion », précision du tri et latence avec l'outil.
3. **Décision** : A, A′ ou B, puis développement selon les issues du jalon.

## 10. Découpage

Le découpage en user stories vit dans les issues GitHub du jalon « Réponse différée ». Ordre conseillé : les deux spikes, le socle technique, le parcours nominal (triage, annonce, worker, diffusion), puis les cas limites, l'exploitation et les options.

Ce chantier s'appuie sur le socle de la V1 (TypeScript, déploiement, modèle d'interaction). Il peut être intégré à la V1 ou la suivre.

## 11. Sources

- Alexa — [AudioPlayer Interface Reference](https://developer.amazon.com/en-US/docs/alexa/custom-skills/audioplayer-interface-reference.html), [Stream Long-Form Audio with AudioPlayer](https://developer.amazon.com/en-US/docs/alexa/custom-skills/use-long-form-audio.html)
- Alexa — [Reminders Overview](https://developer.amazon.com/en-US/docs/alexa/smapi/alexa-reminders-overview.html), [Reminders API Reference](https://developer.amazon.com/en-US/docs/alexa/smapi/alexa-reminders-api-reference.html)
- Alexa — [About Proactive Events](https://developer.amazon.com/en-US/docs/alexa/smapi/proactive-events-api.html), [Proactive Events Schemas](https://developer.amazon.com/en-US/docs/alexa/smapi/schemas-for-proactive-events.html)
- Alexa — [Progressive Response API](https://developer.amazon.com/en-US/docs/alexa/custom-skills/progressive-response-api-reference.html), [Custom tasks and routines](https://developer.amazon.com/fr-FR/docs/alexa/custom-skills/integrate-custom-task-with-alexa-routines.html)
- Alexa+ — [AI-native SDKs for Alexa+](https://developer.amazon.com/en-US/blogs/alexa/alexa-skills-kit/2025/02/new-alexa-announce-blog), [Les Alexiens : bêta en France](https://www.lesalexiens.fr/actualites/amazon-lance-la-beta-alexa-plus-en-france/), [Lowpass : skills et Alexa+](https://www.lowpass.cc/p/amazon-alex-plus-skills-missing-voice-developer-worries)
- Sonos — [Fil de la communauté sur AudioPlayer](https://en.community.sonos.com/amazon-alexa-and-sonos-229102/is-the-alexa-audioplayer-interface-now-fully-supported-6856243) (ancien, non confirmé pour l'Arc)
- Voice Monkey — [Fiche de la skill](https://skills-store.amazon.com/deeplink/dp/B08C6Z4C3R)
- AWS — [Lambda response streaming](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html), [Voix Polly](https://docs.aws.amazon.com/polly/latest/dg/available-voices.html), [Tarifs Polly](https://aws.amazon.com/polly/pricing/)
- Claude — modèles et tarifs relevés dans la référence de l'API (Haiku 5.5, Sonnet 5.5, Opus 5.5)
