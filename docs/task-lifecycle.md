# Task Lifecycle

Diagrammet viser, hvordan en opgave bevæger sig gennem softwarefabrikken
fra den oprindelige idé til færdig udvikling og menneskelig godkendelse.

```mermaid
flowchart TD
    Ideas["Ideas<br/>Jeg skriver en idé"]
    Refining["Refining<br/>AI udarbejder specifikation<br/>med kontekst fra Neo4j"]
    Ready["Ready for approval<br/>Jeg gennemgår specifikationen"]
    Approved["Approved<br/>Afventer ledig Runner"]
    Building["Building<br/>Coding Agent udvikler på issue-N<br/>Runner validerer resultatet"]
    Waiting["Waiting for you<br/>Coding Agent har spørgsmål"]
    Stuck["Stuck<br/>Fejl eller timeout"]
    Flagged["Flagged<br/>Ændringer i eksisterende tests<br/>eller .github-filer"]
    QA["Your QA<br/>Pull request og AI Review<br/>Jeg gennemgår resultatet"]
    Done["Done<br/>Pull request merget til main"]

    Ideas --> Refining
    Refining --> Ready
    Ready -->|Afklarende kommentar| Refining
    Ready -->|Jeg godkender| Approved
    Approved -->|Én opgave ad gangen| Building

    Building -->|Spørgsmål| Waiting
    Waiting -->|Jeg svarer| Approved

    Building -->|Fejl eller over 30 min.| Stuck
    Stuck -->|Manuelt genforsøg| Approved

    Building -->|Pull request oprettet| QA

    Building -.->|Runner opdager ændringer| Flagged
    Flagged -.->|Advarselslabel på PR| QA

    QA -->|QA-feedback og ny godkendelse| Approved
    QA -->|Jeg godkender og merger| Done
    QA -->|PR lukkes uden merge| Stuck

    classDef human fill:#FFF3E0,stroke:#EF6C00,color:#222
    classDef automatic fill:#EDE7F6,stroke:#7E57C2,color:#222
    classDef error fill:#FFEBEE,stroke:#C62828,color:#222
    classDef complete fill:#E8F5E9,stroke:#388E3C,color:#222
    classDef warning fill:#FFF9C4,stroke:#F9A825,color:#222

    class Ideas,Ready,Waiting,QA human
    class Refining,Approved,Building automatic
    class Stuck error
    class Done complete
    class Flagged warning
```

## Farveforklaring

- Orange: Menneskelig interaktion og kontrol.
- Lilla: Automatiseret behandling eller venteposition.
- Rød: Fejl eller timeout.
- Gul: Advarsel om ændringer, der kræver ekstra opmærksomhed.
- Grøn: Gennemført opgave.

## Flagged

Flagged er en advarselslabel på pull requesten og ikke en selvstændig
opgavestatus. Hvis Runnerens uafhængige validering registrerer ændringer
i eksisterende tests eller filer under .github, markeres pull requesten
med Flagged. Opgaven fortsætter til Your QA, hvor ændringerne gennemgås
af brugeren.
