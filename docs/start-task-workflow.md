# Start Task Workflow

Workflowet kører hvert minut under den fælles [Task Lock](task-lock.md). Det genoptager først en uafsluttet afsendelse. Ellers kontrollerer det, om et åbent issue allerede har labelen `Building`, og vælger det ældste kvalificerede `Approved` issue efter issue-nummer.

Et nyt issue skal være oprettet af Isabellabmj. Den seneste hændelse for labelen `Approved` i GitHub-tidslinjen skal være en tilføjelse foretaget af Isabellabmj. Workflowet bruger hele den seneste kommentar fra Isabellabmj med præfikset `[AI-REFINEMENT]` før godkendelsen, inklusive eventuelt checkpoint og oprindelige linjeskift. Hvis kommentaren er redigeret efter godkendelsen, skal labelen fjernes og sættes igen af Isabellabmj. Ved en godkendelse uden en specifikationskommentar afviser Runneren den tomme specifikation.

## Opsætning i n8n

1. Konfigurer den fælles Task Lock og det tilhørende Error Workflow som beskrevet i [Task Lock](task-lock.md).
2. Brug Data Table `factory_runner_tasks` i samme n8n-projekt, og behold eksisterende rækker. Opret eventuelle manglende kolonner nedenfor. n8n tilføjer selv rækkens `id`.
3. Importér [workflowet](../workflows/start-task-workflow.json), og kontrollér forbindelserne til Task Lock Workflow, Error Workflow og GitHub-credentialen. GitHub-credentialen bruges også til at læse tidslinjen og skrive labels og kommentarer.
4. Vælg den eksisterende Header Auth-credential `Software Factory - Runner` i **Submit to Runner**. Credentialens header skal hedde `X-API-Key`. Workflowet sender en JSON-body med `issue_id` og `specification` til `http://host.docker.internal:8765/tasks`.
5. Gennemfør Human QA med testopgaver, før den importerede version erstatter den eksisterende planlagte kørsel.

| Kolonne | Type | Indhold |
| --- | --- | --- |
| `issue_number` | Number | GitHub-issue-nummer |
| `branch` | String | Runnerens branch `issue-N` |
| `specification` | String | Den præcise afsendte specifikation |
| `status` | String | `Pending`, `Rejecting`, `Rejected` eller den seneste status modtaget fra Runneren |
| `run_id` | String | Runnerens Run ID. Tom før accept og ved permanent afvisning |
| `rejection_reason` | String | Workflowets forklaring ved en permanent afvisning |
| `result_processed` | Boolean | Collect Results har kvitteret for den afsluttede kørsel |
| `resume_answer` | String | Refine Tasks gemte svar og input til genoptagelse på den afsluttede Question-række |
| `restart_from` | String | Run ID for den tidligere kørsel ved en manuel genstart |
| `restart_approval_id` | String | ID for den manuelle GitHub-godkendelse ved en genstart |

Tabellen ligger i n8n's persistente database. Collect Results kan finde accepterede afsendelser på rækker med et udfyldt `run_id` og bruge det som nøgle til Runnerens [resultatendpoint](../runner/README.md#http-contract). Status kan allerede være `Done`, `Question` eller `Stuck`, hvis workflowet genafsendte en tidligere accepteret opgave. `Rejected` betyder, at selve forespørgslen blev afvist og håndteret på GitHub.

## Svar til Coding Agent

Tilføj String-kolonnen `resume_answer` til den eksisterende tabel, og behold rækkerne. Opdatér både [Refine Task](../workflows/refine-task-workflow.json) og Start Task i samme n8n-projekt. Vælg den eksisterende GitHub-credential i de nye GitHub-noder.

Når Collect Results har behandlet et `Question`-resultat og issuet står i `Waiting for you`, bruger Refine Task den første nye, ikke-tomme kommentar fra Isabellabmj efter spørgsmålet. Fabrikkens markerede kommentarer og kommentarer fra GitHub Apps springes over. Skriv svar på alle spørgsmål fra samme kørsel i én kommentar.

Under Task Lock gemmer Refine Task svaret før overgangen til `Approved`. Ved et afbrudt labelskift genbruges det gemte svar. Start Task opretter en ny afsendelsesrække med den tidligere godkendte specifikation og afklaringen, når fabrikken er ledig. Den tidligere Runner-kørsel beholder sit Run ID og sit resultat. Runnerens eksisterende grænse på 64 KiB gælder for det samlede input.

## Manuel genstart

Tilføj de to genstartskolonner til den eksisterende tabel, og opdatér Runneren, før den nye version af Start Task importeres. Runneren opgraderer sin eksisterende SQLite-database og bevarer tidligere resultater.

Isabellabmj kan manuelt fjerne labelen `Stuck` eller `Your QA` og tilføje `Approved` uden at ændre den godkendte specifikation. Ved genapproval fra `Your QA` afventer Start Task, at begge labelændringer er registreret, og at Collect Results har kvitteret for den seneste `Done`-kørsel.

Den nye `Approved`-hændelse skal ligge efter den seneste tilføjelse af `Your QA` i GitHub-tidslinjen. Hvis `Approved` allerede sidder på opgaven, skal labelen fjernes og tilføjes igen.

Når den seneste Runner-kørsel er `Done`, bruger Start Task også genstart efter en ny refinement. Workflowet afventer, at Collect Results har kvitteret, og sender den senest godkendte specifikation med denne kørsels Run ID i `restart_from`. Rækker med status `Rejected` springes over ved valg af forgænger. Deres registrerede godkendelses-ID'er tæller fortsat som brugte, og historikken bevares.

Start Task genbruger genstartsmekanismen fra `Stuck`. Under Task Lock opretter workflowet en ny række i `factory_runner_tasks` med GitHub-hændelsens ID i `restart_approval_id` og den forrige kørsels Run ID i `restart_from`. En godkendelse, der allerede er registreret i tabellen, opretter ingen ny række. Runneren tildeler et nyt Run ID og bruger `restart_from` til at returnere samme nye Run ID ved gentagne HTTP-anmodninger. Tidligere tabelrækker samt Runnerens Run IDs, status og resultater kan stadig læses. En ny udviklingskørsel bruger den eksisterende issue-branch.

## Genforsøg og afvisninger

- Workflowet opretter en `Pending` række, inden det sætter `Building` og kontakter Runneren. Rækken indeholder de værdier, der skal genbruges ved genforsøg.
- Ved forbindelsesfejl, timeout, midlertidige HTTP-fejl eller en optaget Runner forbliver rækken `Pending`. Næste planlagte kørsel prøver igen med samme request body, også hvis opgaven allerede er `Building`. Et andet åbent `Building` issue sætter genforsøget på pause.
- Hvis Runneren har accepteret opgaven, men n8n afbrydes inden lagring, giver samme issue-nummer og specifikation samme Run ID fra Runnerens persistente lager. Både HTTP 202 og 200 gemmer Run ID og Runner-status på den eksisterende række.
- Ved permanent fejl, f.eks. HTTP 400, 401 eller 403, gemmes forklaringen med status `Rejecting`. Workflowet sætter derefter `Stuck`, skriver en kommentar og afslutter med `Rejected`. En afbrydelse under dette forløb genoptager GitHub-opdateringen. Kommentaren har en markør for tabelrækken, så et genforsøg kan genkende en allerede skrevet kommentar fra Isabellabmj.

## Test

Kør `node --test` og `python -m unittest discover -s runner/tests -v`. Node-testene dækker valg af godkendt specifikation, de relevante workflow-forbindelser, uændret request body ved genforsøg og accept eller afvisning af Runner-svar. Runnerens API-tests dækker blandt andet dubletter og persistens.

Ved rettelsen til issue #38 bestod 80 Node-tests og 26 Runner-tests lokalt. Regressionstesten bruger to afsluttede `Done`-kørsler efterfulgt af to afviste afsendelser. Den verificerer, at den næste afsendelse bruger den nygodkendte specifikation og den anden kørsels Run ID, at brugte godkendelser afvises, og at de fire historikrækker forbliver uændrede. Runner-testene verificerer, at tidligere resultater bevares ved genstart. Human QA i n8n blev ikke kørt i det isolerede workspace.

Ved Human QA skal Isabellabmj importere workflowet og kontrollere følgende i n8n.

1. Godkend et testissue med flere specifikationskommentarer. Kontrollér den valgte kommentar, `Building`, og at tabellen indeholder issue-nummer, branch, præcis specifikation, status og Run ID.
2. Afprøv en godkendelse fra en anden bruger og et allerede åbent `Building` issue. Kontrollér, at der ikke afsendes en ny opgave.
3. Afprøv en utilgængelig eller optaget Runner og kontrollér, at samme række og request body bruges næste minut. Afbryd en kørsel efter en accepteret afsendelse og før **Store Run ID**. Kontrollér, at genforsøget på det nuværende `Building` issue gemmer Runnerens oprindelige Run ID.
4. Afprøv en ugyldig specifikation og en forkert API-nøgle i et testmiljø. Kontrollér `Stuck`, forklaringen i issue-kommentaren og `Rejected` i tabellen.
5. Skift en testopgave fra henholdsvis `Stuck` og `Your QA` til `Approved` med uændret specifikation. Kontrollér, at den nye tabelrække får et nyt Run ID, og at den tidligere række og dens Runner-resultat stadig kan læses. Gentag HTTP-anmodningen, og kontrollér, at den returnerer det nye Run ID.
6. Genstart n8n og kontrollér, at tabellen fortsat indeholder rækkerne, og at **Release Task Lock** frigiver låsen efter håndterede forsøg.
