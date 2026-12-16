# Architecture

Arkitekturdiagrammet viser softwarefabrikkens centrale komponenter,
kommunikation, automatisering og menneskelige kontrol.

```mermaid
flowchart TD
    Human["Human<br/>Idéer, godkendelse og QA"]
    GitHub["GitHub<br/>Issues, labels, branches og PRs"]

    Human <-->|Human control| GitHub

    N8N["n8n - Workflow Orchestration<br/>Refinement, Start Task, Collect Results<br/>Track PRs, Task Lock, AI Review<br/>Memory, MCP og Metrics"]

    GitHub <-->|GitHub API| N8N

    Neo4j[("Neo4j<br/>Vector and Graph Memory")]
    Tables[("n8n Data Tables")]

    N8N <--> Neo4j
    N8N <--> Tables

    subgraph Host["Windows Host"]
        Runner["Python Runner<br/>Flask and Waitress"]
        SQLite[("SQLite")]

        Runner <--> SQLite

        subgraph Docker["Docker Desktop"]
            Agent["Isolated Coding Agent<br/>Codex - No external network"]
            Tests["Independent Test Container"]
            Relay["Trusted Model Relay"]
            MCP["Optional MCP Relay"]

            Agent <--> Relay
            Agent <--> MCP
        end

        Runner <--> Agent
        Runner <--> Tests
    end

    N8N <-->|HTTP API| Runner
    Runner <-->|Clone and push| GitHub
    MCP <-->|Authenticated MCP| N8N

    OpenAI["OpenAI API<br/>Refinement and AI Review"]
    Codex["OpenAI API<br/>GPT-5.3-Codex"]

    N8N <--> OpenAI
    Relay <--> Codex

    classDef human fill:#F3E5F5,stroke:#8E24AA,color:#222
    classDef github fill:#E8EAF6,stroke:#3949AB,color:#222
    classDef workflow fill:#FFF3E0,stroke:#EF6C00,color:#222
    classDef runner fill:#E3F2FD,stroke:#1976D2,color:#222
    classDef database fill:#E8F5E9,stroke:#388E3C,color:#222
    classDef ai fill:#FCE4EC,stroke:#C2185B,color:#222

    class Human human
    class GitHub github
    class N8N workflow
    class Runner,Agent,Tests,Relay,MCP runner
    class SQLite,Neo4j,Tables database
    class OpenAI,Codex ai
```
