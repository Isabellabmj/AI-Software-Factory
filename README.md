# AI-Software-Factory
En AI-drevet softwarefabrik der anvender n8n, GitHub og en coding agent til at automatisere softwareudvikling med menneskelig kontrol og godkendelse.

## Exam Deliverables

- [n8n Workflows](workflows/)
- [Python Runner](runner/)
- [Architecture Diagram](docs/architecture.md)
- [Task Lifecycle Diagram](docs/task-lifecycle.md)
- [Specification Template](docs/specification-template.md)
- [AI Refinement Prompt](workflows/refine-task-workflow.json)

### Completed Tasks

| Task | Issue | Pull Request |
| --- | --- | --- |
| Calculator | [#1](../../issues/1) | [#13](../../pull/13) |
| Special Movement Rules | [#52](../../issues/52) | [#53](../../pull/53) |
| Save and Load Game | [#55](../../issues/55) | [#56](../../pull/56) |
| Game Timer | [#58](../../issues/58) | [#59](../../pull/59) |
| Easy Computer Opponent | [#60](../../issues/60) | [#61](../../pull/61) |

Rapporten afleveres separat i WISEflow.

## Opsætning og dokumentation

- [Opsætning og test af Start Task Workflow](docs/start-task-workflow.md)
- [Opsætning og test af Collect Results Workflow](docs/collect-results-workflow.md)
- [Opgavehukommelse i Neo4j](docs/task-memory.md)
- [Opsætning og opstart af Python Runner](runner/README.md)

## Opgavestatistik

Genstart den opdaterede Runner med den eksisterende database. Importér og aktivér
`workflows/metrics-workflow.json` i n8n med samme GitHub- og Runner-adgang som
Collect Results og tabellen `factory_runner_tasks`. Begræns n8n-porten til
localhost (Docker-portbinding `127.0.0.1:5678:5678`) og udeluk stien fra
eventuelle offentlige proxyer eller tunneller. Webhooken kræver intet login.
Åbn [dashboardet](http://localhost:5678/webhook/factory-metrics) for at hente friske tal.

En opgave svarer til ét GitHub-issue. Første forsøg betyder én Runner-kørsel
med Done blandt opgaver med seneste status Done eller Stuck. Stuck fra
Collect Results eller GitHub tæller også. Spørgsmål tælles på tværs af alle
forsøg, også for åbne opgaver. Tiden summeres fra start til resultat for
hvert forsøg uden ventetid mellem forsøg. For ældre kørsler bruges om muligt
tiden fra oprettelse til seneste opdatering af den behandlede n8n-række (≈),
som kan inkludere kø og afhentning. Opgaver med manglende tider udelades
fra gennemsnittet.

