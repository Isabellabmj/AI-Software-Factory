# Collect Results Workflow

Workflowet kører hvert minut under den fælles [Task Lock](task-lock.md). Det læser gemte Runner-kørsler i `factory_runner_tasks` og kontrollerer, at issuet er oprettet af Isabellabmj. Hvert Runner-svar kontrolleres mod rækkens Run ID, issue-nummer og branch.

## Import og konfiguration

1. Brug samme n8n-projekt som Start Task Workflow. Konfigurer den eksisterende Task Lock og det tilhørende Error Workflow som beskrevet i [Task Lock](task-lock.md).
2. Brug den eksisterende Data Table `factory_runner_tasks`. Behold alle [Start Task-kolonner](start-task-workflow.md#opsætning-i-n8n) og tilføj `result_state` som String. Eksisterende rækker kan have tom `result_state`. Workflowet bruger de automatisk oprettede felter `id` og `createdAt`.
3. Importér [Collect Results Workflow](../workflows/collect-results-workflow.json). Vælg den eksisterende tabel i Data Table-noderne, hvis n8n beder om det. Kontrollér, at **Acquire Task Lock** og **Release Task Lock** peger på **Task Lock Workflow**, og at indstillingen **Error workflow** peger på **Task Lock Error Workflow**. Behold rækkefølgen `v1` og placér frigivelsesgrenen under arbejdsgrenen.
4. Vælg **Software Factory - Runner** som Header Auth-credential i **Read Runner Result** og **Acknowledge Runner**. Credentialens header skal være `X-API-Key`. Standardadressen er `http://host.docker.internal:8765`. Hvis installationen bruger en anden adresse, ret begge URL'er.
5. Vælg den eksisterende **GitHub account**-credential for Isabellabmj i GitHub HTTP-noderne. Den skal kunne læse repository, branches, issues, statushistorik, kommentarer og PR'er, samt skrive issues, kommentarer og PR'er i `Isabellabmj/AI-Software-Factory`. Workflowet genkender resultatkommentarer skrevet af Isabellabmj.
6. Kontrollér et manuelt forsøg fra **Schedule Trigger**, og publicér workflowet for at aktivere minutplanen.

| Felt i Data Table | Type | Brug |
| --- | --- | --- |
| `id` | Automatisk | Identificerer rækken ved opdatering |
| `createdAt` | Automatisk | Tidspunkt for den oprindelige afsendelse |
| `issue_number` | Number | Issue-nummer til GitHub og kontrol af Runner-svar |
| `branch` | String | Branch i formatet `issue-N` |
| `run_id` | String | Runnerens Run ID |
| `status` | String | Seneste status. Et Done-resultat uden PR-ændringer kan registreres som Stuck |
| `result_state` | String | Tom under behandling, `applied` efter behandling og `acknowledged` efter bekræftet acknowledgement. `ignored` bruges for issues fra andre forfattere |

## Behandling og genforsøg

- **Queued** og **Running** opdaterer tabellens status.
- **Done** genbruger en eksisterende PR fra samme repository og branch til `main`, eller opretter en, hvis der er ændringer. Hvis branchen mangler eller sammenligningen viser, at der ingen PR-ændringer er, håndteres resultatet som **Stuck** med en forklarende kommentar.
- **Question** kommenterer Coding Agentens spørgsmål og flytter issuet til **Waiting for you**. **Stuck** kommenterer fejl og flytter issuet til **Stuck**. En markør med Run ID gør resultatkommentaren genkendelig på tværs af forsøg.
- Før workflowet ændrer status, skal issuet fortsat være åbent og have **Building** som eneste status. Workflowet kontrollerer statushistorikken og nyere afsendelser. Et forældet resultat afsluttes med acknowledgement, mens GitHub-issuet beholder sin status. De øvrige labels læses igen før opdateringen. GitHub tilbyder ingen atomisk kontrol af statushistorikken sammen med opdatering af labels. En manuel ændring mellem sidste kontrol og selve opdateringen kan derfor konkurrere med workflowet.
- Først når de nødvendige handlinger er gennemført, gemmes `applied`, og Runneren modtager `POST /tasks/<run_id>/ack`. Ved et afbrudt acknowledgement genoptages kaldet fra det gemte trin. Runneren understøtter gentagne acknowledgements. HTTP-fejl og afviste Runner-svar kan ses på nodens fejludgang i n8n-eksekveringen. En række uden færdigmarkering forsøges igen ved næste kørsel.

## Test

Kør `node --test` og `python -m unittest discover -s runner/tests -v`. Node-testene simulerer workflowets noder, data og API-svar lokalt.

Til integrationstesten for issue #18 i n8n skal den eksisterende række have `issue_number` 18, `branch` `issue-18`, det rigtige Run ID og tom `result_state`. Brug rækken fra den oprindelige afsendelse, så dens `createdAt` svarer til afsendelsen. Kontrollér, at Runneren har et terminalt resultat, og følg næste planlagte kørsel. Kontrollér den forventede GitHub-handling, øvrige labels og `result_state = acknowledged`. Kør derefter workflowet igen og kontrollér, at det hverken opretter en ekstra PR eller gentager kommentaren. For at teste genoptagelse kan Runnerens acknowledgement midlertidigt gøres utilgængeligt i en testinstallation. Kontrollér `applied`, genstart n8n, genskab adgangen, og kontrollér `acknowledged`.
