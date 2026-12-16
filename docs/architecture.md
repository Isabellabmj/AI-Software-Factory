# Architecture

Arkitekturdiagrammet viser softwarefabrikkens centrale komponenter,
kommunikation, automatisering og menneskelige kontrol.

```mermaid
flowchart TD
    Human["Human<br/>Idéer, godkendelse og QA"]
    GitHub["GitHub<br/>Issues, labels, branches og PRs"]

    Human <-->|Human control| GitHub

    subgraph N8N["n8n - Workflow Orchestration"]
        Refine["Refine Task"]
        Start["Start Task"]
        Collect["Collect Results"]
        Track["Track Pull Requests"]
        Lock["Task Lock"]
        Review["AI Review"]
        Memory["Task Memory"]
        MCP["MCP Server"]
        Metrics["Metrics"]
        Tables[("n8n Data Tables")]

        Collect --> Review
        Refine <--> Memory
        MCP <--> Memory

        Refine <--> Lock
        Start <--> Lock
        Track <--> Lock
        Lock <--> Tables
        Start --> Tables
        Collect <--> Tables
        Metrics --> Tables
    end

    GitHub <-->|GitHub API| N8N

    Neo4j[("Neo4j<br/>Vector and Graph Memory")]
    Memory <--> Neo4j

    subgraph Host["Windows Host"]
        Runner["Python Runner<br/>Flask and Waitress"]
        SQLite[("SQLite<br/>Task History")]

        Runner <--> SQLite

        subgraph Docker["Docker Desktop"]
            Agent["Isolated Coding Agent<br/>Codex - No external network"]
            Validation["Independent Test Container<br/>Python and Node.js"]
            Relay["Trusted Model Relay"]
            MemoryRelay["Optional MCP Relay"]

            Agent <-->|Unix socket| Relay
            Agent <-->|Unix socket| MemoryRelay
        end

        Runner <-->|Specification and result| Agent
        Runner -->|Independent tests| Validation
        Validation -->|Test results| Runner
    end

    Start -->|Approved task - HTTP| Runner
    Runner -->|Task result - HTTP| Collect
    Metrics -->|Run history| Runner

    Runner <-->|Clone and push| GitHub

    MemoryRelay <-->|Authenticated MCP| MCP

    subgraph AI["OpenAI API"]
        Codex["GPT-5.3-Codex"]
        ReviewModel["GPT-4o-mini"]
        RefinementModel["Refinement Model"]
    end

    Relay <--> Codex
    Review <--> ReviewModel
    Refine <--> RefinementModel

    classDef human fill:#F3E5F5,stroke:#8E24AA,color:#222
    classDef github fill:#E8EAF6,stroke:#3949AB,color:#222
    classDef workflow fill:#FFF3E0,stroke:#EF6C00,color:#222
    classDef runner fill:#E3F2FD,stroke:#1976D2,color:#222
    classDef database fill:#E8F5E9,stroke:#388E3C,color:#222
    classDef ai fill:#FCE4EC,stroke:#C2185B,color:#222

    class Human human
    class GitHub github
    class Refine,Start,Collect,Track,Lock,Review,Memory,MCP,Metrics workflow
    class Runner,Agent,Validation,Relay,MemoryRelay runner
    class SQLite,Neo4j,Tables database
    class Codex,ReviewModel,RefinementModel ai
```
