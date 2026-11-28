# Direct audio : correctifs et vérification

## Fonctionnement

- Le clic sur « Lancer le Direct » ouvre le micro. Seule l'action explicite « Démarrer Direct + Musique » démarre avec le micro coupé. L'événement React du bouton ne doit jamais être passé comme argument `startMuted`.
- La capture et la lecture utilisent `/audio/radio-worklet.js`, exécuté sur le fil audio du navigateur. Aucun `setInterval` n'ordonnance la lecture et aucun `ScriptProcessorNode` ne capture le son.
- Le format réseau reste PCM signé 16 bits, mono, 12 000 Hz (192 kbit/s hors transport). Le worklet adapte la fréquence matérielle à ce format, avec des paquets de 40 ms. Cette correction ne change pas le codec ni la qualité nominale de l'ancien flux.
- La lecture attend 320 ms de réserve au démarrage. Après un manque de données, la réserve augmente par pas de 120 ms, jusqu'à 800 ms. Ce sont des objectifs internes, pas une mesure du délai de bout en bout.
- Une réserve supérieure à 1,5 seconde est ramenée vers le direct. Une pause, un arrêt ou une déconnexion efface la réserve. Le volume s'applique à la sortie commune, sans baisse répétée à chaque paquet.
- Le contexte audio est créé et réactivé depuis un geste utilisateur. Une suspension du navigateur est signalée avec une action pour reprendre le son.
- WebSocket est essayé en premier ; le repli HTTP polling reste disponible. Les paquets ne sont pas `volatile`, car cela pourrait créer des trous réguliers en polling. Les files d'envoi sont bornées en cas de congestion.
- Le serveur confirme le démarrage. Seul le studio propriétaire du direct peut fournir ou arrêter son audio. Un paquet tardif ne redémarre pas une émission arrêtée. Cela ne remplace pas une authentification serveur du studio.
- Une reconnexion du studio réannonce le titre. Un auditeur qui avait lancé la lecture reprend automatiquement au retour du direct, tant que son navigateur garde le contexte audio actif.

## Vérifications automatisées

```sh
npm run test:audio
npm run build
```

Les tests couvrent la durée et la hauteur du signal à 12 / 44,1 / 48 kHz, la continuité avec une variation d'arrivée de 120 ms, la reprise après épuisement, la limite de réserve, la transmission réelle via WebSocket et polling, les arrêts, les reconnexions et les interventions acceptées. Le serveur des tests utilise un port local temporaire et remplace uniquement le rendu Next par une réponse HTTP de test.

Un test navigateur supplémentaire utilise un profil Chrome temporaire et un microphone synthétique, sans accéder au microphone physique. Il nécessite un serveur local, compilé avec les derniers changements :

```powershell
$env:PORT='3107'
$env:NODE_ENV='production'
node server.js
```

Dans un second terminal :

```powershell
node tools/radio-browser.test.cjs http://localhost:3107
```

Configurer `CHROME_PATH` si Chrome n'est pas installé à l'emplacement Windows standard. Le test vérifie le signal de sortie réellement rendu, la pause/reprise et la reconnexion des deux côtés.

## Mise en service et essai réel

Déployer ensemble le serveur, les composants et le fichier public du worklet, puis redémarrer le serveur Node et recharger les pages animateur/auditeur. Utiliser HTTPS en ligne (localhost convient aux essais locaux) et un navigateur prenant en charge AudioWorklet.

Vérifier avec deux appareils et un casque : micro audible immédiatement après lancement, volume/coupure du son, pause/reprise sans ancien audio, interruption puis retour réseau, demande de parole acceptée/refusée et arrêt d'antenne. Tester également le navigateur réellement utilisé sur mobile et son passage en arrière-plan.

Ces corrections ne prouvent pas l'absence de panne de l'hébergement, de saturation du serveur ou de suspension audio imposée par le système mobile. Le débit reste proportionnel au nombre d'auditeurs ; une évolution vers une infrastructure de diffusion et un codec compressé reste un chantier distinct si la charge l'exige.
