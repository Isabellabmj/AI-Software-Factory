# Collect Results Workflow

Workflowet kører hvert minut under den fælles [Task Lock](task-lock.md). Det læser accepterede afsendelser fra `factory_runner_tasks` og kontrollerer Runnerens resultat. Runner-svarets Run ID, issue-nummer og branch skal stemme overens med den gemte afsendelse.

| Runner-status | Handling |
| --- | --- |
| `Queued` eller `Running` | Opdaterer tabellens `status`, når den har ændret sig. |
| `Done` | Genbruger en relevant PR eller opretter en PR fra `issue-N` til `main` i samme repository. Flytter issuet til `Your QA`. Hvis branchen mangler eller GitHub bekræfter, at der ingen ændringer er, tilføjes en forklarende kommentar, og status bliver `Stuck`. |
| `Question` | Kommenterer med Coding Agentens spørgsmål og flytter issuet til `Waiting for you`. |
| `Stuck` | Kommenterer med fejlbeskrivelsen og flytter issuet til `Stuck`. |

Øvrige labels bevares. Kun issues oprettet af `Isabellabmj` behandles. Godkendelse og merge af pull requests foretages af brugeren.

## Opsætning i n8n 2.36.9

1. Brug Data Table `factory_runner_tasks` fra [Start Task Workflow](start-task-workflow.md). Behold eksisterende rækker og kolonner, og tilføj en Boolean-kolonne `result_processed`. En eksisterende tom værdi behandles som `false`. Workflowet bruger de eksisterende kolonner `issue_number` (Number), `branch`, `run_id` og `status` (String) samt n8n's systemkolonner `id` og `createdAt`. Det skriver kun `status` og `result_processed`.
2. Importér først [AI Review Workflow](../workflows/ai-review-workflow.json) og derefter [Collect Results Workflow](../workflows/collect-results-workflow.json) i samme projekt som tabellen og Task Lock. Vælg **AI Review Workflow** i **Run AI Review**, og behold **Wait for Sub-Workflow Completion** slået til. Vælg **Task Lock Workflow** i **Acquire Task Lock** og **Release Task Lock**, og kontrollér, at **Error workflow** peger på **Task Lock Error Workflow**.
3. Vælg Header Auth-credentialen **Software Factory - Runner** med headeren `X-API-Key` i **Get Runner Result** og **Acknowledge Runner Result**. Workflowet bruger `GET http://host.docker.internal:8765/tasks/<run_id>` og `POST http://host.docker.internal:8765/tasks/<run_id>/ack`.
4. Vælg GitHub-credentialen for `Isabellabmj` i GitHub HTTP-noderne. Adgangen skal omfatte Issues (læs og skriv), Pull requests (læs og skriv) og Contents (læs) for `Isabellabmj/AI-Software-Factory`. Resultatkommentarer genkendes på både afsender og Run ID-markør.
5. Kontrollér statuslabels `Building`, `Your QA`, `Waiting for you` og `Stuck`. Importen er inaktiv. Aktivér workflowet, når Human QA er klar til at behandle eksisterende resultater.

Collect Results skriver Runnerens testresultater og antal ændrede filer i pull requestens beskrivelse. Når Runneren markerer ændringer af eksisterende testfiler eller filer under `.github/`, tilføjer workflowet en advarsel og sikrer labelen `Flagged` på pull requesten før overgangen til `Your QA`. GitHub-credentialen skal kunne oprette og tilføje labels samt redigere pull requests.

## Genoptagelse og historik

- Workflowet søger efter en åben PR for det præcise branchpar i repositoryet eller en PR markeret med samme Run ID. Det søger også gennem issuets tidslinje efter en resultatkommentar med samme Run ID. Dermed kan næste kørsel genbruge en allerede gennemført handling efter en afbrydelse.
- Runneren kvitteres først efter GitHub-handlingerne. Efter en verificeret kvittering gemmes `result_processed = true` sammen med den endelige status. En mistet kvittering eller afbrudt tabelopdatering kan prøves igen, da Runnerens acknowledgement-endpoint er idempotent.
- Et resultat fra en ældre afsendelse eller en afsluttet eller erstattet `Building`-periode kvitteres som forældet uden GitHub-ændringer. Workflowet bruger afsendelsens `createdAt`, issuehistorikken og en ny kontrol før labelændringen. En manglende eller uafklaret tidslinje for et aktuelt `Building` issue udsætter behandlingen. Uautoriserede issues, ugyldige svar og API- eller netværksfejl efterlader resultatet ubehandlet til næste kørsel.
- Task Lock koordinerer factory-workflows. Direkte GitHub-ændringer kan stadig ske mellem den sidste læsning og en skrivning, da GitHub-opslag og labelændring er separate anmodninger. GitHub-markeret deduplikering afhænger af, at den tidligere skrivning er synlig, når næste kørsel læser historikken.

## Human QA

Brug issue #18 med det eksisterende færdige Runner-resultat. Kontrollér, at der kun findes én relevant PR, at den bruger `issue-18` → `main`, at status og øvrige labels er korrekte, og at Runneren kvitteres før `result_processed` bliver sat. Kør igen og kontrollér, at der ikke oprettes flere PR'er. Afprøv spørgsmål, fejl, manglende ændringer, afbrudt behandling og nyere manuelle statusændringer med separate testopgaver. Kør de lokale tests med `node --test` og `python -m unittest discover -s runner/tests -v`.

## Vejledende AI-review

I **AI Review Workflow** vælges OpenAI-credentialen fra Refine Task i **Generate AI Review** og GitHub-credentialen i **List PR Comments**, **Read PR Files** og **Post AI Review**. Bevar kolonnen `specification` fra Start Task. Reviewet bruger `gpt-4o-mini` via Chat Completions. Brug fortsat en anden model til Coding Agent (Codex).

Collect Results beholder opgavelåsen under kaldet. AI Review kører som et sub-workflow uden egen tidsplan. Først når kommentaren er bekræftet eller genfundet, kontrollerer Collect Results igen issuets status før en eventuel overgang til `Your QA`.

Før overgangen til `Your QA` sender workflowet afsnittet `## Acceptance Criteria` fra den gemte specifikation, Runnerens resumé (op til 8.000 tegn), validering og PR-filernes ændringer (op til 60.000 tegn) til OpenAI. Kontrollér, at disse data må deles. Manglende patches og afkortede ændringer markeres i kommentaren. Uden kriterier får PR'en en besked om manuel gennemgang. Modellen har ingen værktøjer. Uanset fund går sagen til menneskelig QA, og kun brugeren kan godkende og merge.

Ved API-fejl eller ufuldstændige modelsvar prøver næste kørsel igen før kvittering. Kommentaren genkendes på GitHub-afsender og markøren `factory-ai-review` med Run ID på første linje. Senere commits uden en ny kørsel udløser ikke et nyt review.

Ved manuel test i et testmiljø kan to opgaver have kriteriet “Afvis negative beløb, men tillad nul”. Lad den ene ændring acceptere alle beløb undtagen nul og den anden acceptere beløb fra nul og op. Kontrollér, at første PR får en kommentar om begge fejl med et rettelsesforslag, at anden PR ikke får samme kritik, og at ingen af dem godkendes automatisk. Gentag indsamlingen og kontrollér, at der kun er én reviewkommentar pr. kørsel.
