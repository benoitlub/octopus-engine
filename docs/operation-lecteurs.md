# Opération Lecteurs — protection du consentement

Une mission `social.publish` soumise à une validation humaine ne doit pas devenir exécutable par le seul ajout de `authorizedResources:["social.publish"]`.

`src/execution-policy.ts` contrôle le veto, une approbation rejetée et `requires-human-approval` à la réception de la mission et à l'appel direct de l'adaptateur. La politique est conservée dans l'enveloppe transmise à Publisher. La prévisualisation explicite reste possible, sans donner d'autorisation de diffusion réelle.

`src/__tests__/publication-veto.test.ts` vérifie les deux frontières et l'absence de tout appel à l'exécuteur en cas de veto. Résultat local : 42/42 tests (40 avant modification), vérification TypeScript et build réussis. Le scénario Opération Lecteurs du dépôt Publisher importe ce build avec les implémentations réelles de Gérard et Publisher ; tous les services externes y sont simulés.

Aucun service, secret, agent, workflow permanent ou déploiement n'est ajouté. Aucune publication ou programmation existante n'est modifiée. La PR doit être revue et fusionnée manuellement.
