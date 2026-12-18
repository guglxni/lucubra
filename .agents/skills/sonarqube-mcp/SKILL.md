---
name: sonarqube-mcp
description: Reading SonarQube Cloud issues, taint flows, rules and gate status through the SonarQube MCP server, and writing issue status back after approval. Use for src/scout/sonar.ts, src/oracle/sonar-taint.ts and the gate rung.
---

# SonarQube MCP server

Start (docs/SETUP.md section 6): `docker run --init --pull=always -i --rm -e SONARQUBE_TOKEN -e SONARQUBE_ORG sonarsource/sonarqube-mcp`. In Omega: `McpStdioClient` plus `importMcpTools(client, { namePrefix: "sonar_" })`.

Tools used:

| Tool | Use |
| --- | --- |
| `search_sonar_issues_in_projects` | Intake and taint oracle (filter to security rules) |
| `show_rule` | Rule text for the Justifier and task files |
| `get_project_quality_gate_status` | Gate rung (for the PR) |
| `get_file_coverage_details` | Cross-check coverage rung |
| `list_pull_requests` | Find the PR analysis |
| `change_sonar_issue_status` | Write-back after approval only, with the statement id in the comment |

Not used (paid or unavailable on free plan): `search_dependency_risks`, `get_upstream_call_flow`.

Restrict toolsets with `SONARQUBE_TOOLSETS=issues,quality-gates,rules,coverage` and use `SONARQUBE_READ_ONLY=true` for every process except the write-back step.
