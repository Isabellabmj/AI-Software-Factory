# Opgavehukommelse i Neo4j

## Opsætning

1. Brug en separat database med navnet `factorymemory` på Neo4j 5.15+ med HTTP-transaktioner og vektorindeks. På en server med flere databaser kan administratoren køre `CREATE DATABASE factorymemory IF NOT EXISTS WAIT` i systemdatabasen. Alternativt bruges en ny, isoleret instans med `factorymemory` som standarddatabase. Brug aldrig en tidligere projektdatabase.
2. Kør `cypher-shell -d factorymemory -f workflows/task-memory.cypher` med administratorens login. Filen opretter entydighedskrav og et 1536-dimensionalt cosinusindeks. Kontrollér med `SHOW VECTOR INDEXES`, at task_embedding er ONLINE.
3. Importér [Sync Task Memory](../workflows/sync-task-memory-workflow.json) og opdatér [Refine Task](../workflows/refine-task-workflow.json) i n8n. Vælg GitHub- og OpenAI-konti som i de øvrige workflows. Tilknyt HTTP Basic Auth til Save Task, Save File Relationships og Find Related Tasks. Giv synkroniseringen læse- og skriveadgang og Refine læseadgang til den isolerede database. Tilpas værtsnavnet neo4j i alle tre URL'er. Brug HTTPS uden for et beskyttet lokalt net.
4. Kør Daily Sync manuelt første gang. Aktivér derefter workflowet. Det læser hver dag kl. 02 i n8n's tidszone alle åbne og lukkede issues med Done fra Isabellabmj. Det genberegner embeddings for hele udvalget ved hver kørsel. Afstem intervallet med API-kvoter og omkostninger.

## Data og søgning

Beskrivelsen er issuets body. Begge workflows sender op til 8000 tegn fra titel og beskrivelse til OpenAI text-embedding-3-small. Ved modelskift skal hele hukommelsen genindekseres med samme model som forespørgslerne. Kun markerede kommentarer fra Isabellabmj bruges til spørgsmål og Runner-afvisninger. Filhistorikken omfatter alle PR'er fra samme repositories issue-N-gren til main, også afviste forsøg. GitHubs PR-filendpoint kan højst levere 3000 filer pr. PR. Tidligere relationer bevares ved gentagelser. Opgaver uden PR gemmes også.

Refine henter op til fem andre opgaver med score på mindst 0,35 samt spørgsmål, afvisninger og delte filer. Historikken sendes som ubetroet kontekst til chatmodellen. Hvis opslaget fejler, fortsætter refinement med tom historik. Kontrollér available i Prepare Memory Context. Skrivefejl stopper synkroniseringen og kan genkøres.

## Kontrol

Kør `node --test tests/*.test.cjs`. For at teste de faktiske Cypher-forespørgsler oprettes en tom lokal testdatabase factorymemorytest på port 7474. Kør samme skemafil med `-d factorymemorytest`, sæt miljøvariablen FACTORY_MEMORY_TEST_AUTH til testbrugerens brugernavn og adgangskode adskilt af kolon, og kør testene igen. Testen bruger tre syntetiske vektorer og rydder sine egne data op.

Kontrollér semantisk relevans med rigtige embeddings ved at synkronisere Done-opgaver om fx login, fakturering og søgning. Kør Refine Task fra triggeren med en idé om nulstilling af adgangskoder. Kontrollér at login ligger før uvedkommende emner i Prepare Memory Context, og at specifikationen kun bruger relevante erfaringer. Sammenlign delte filer med følgende opslag, hvor 42 erstattes med et kendt issue.

```cypher
MATCH (t:Task {issueNumber: 42})
OPTIONAL MATCH (t)-[:CHANGED]->(f:File)
OPTIONAL MATCH (f)<-[:CHANGED]-(other:Task) WHERE other <> t
RETURN t.title, t.description, t.status, f.path, collect(other.issueNumber) AS relatedIssues
```
