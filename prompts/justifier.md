# Task: justify {{advisoryId}} for {{repo}}@{{baseSha7}}

Agent: justifier (read only). CWE: {{cwe}}. Symbol: {{symbol}}. Argument: {{argument}}.

Oracle verdicts (id, kind, verdict, detail):
{{oracleTable}}

SonarQube taint flows touching the symbol: {{taintSummaryOrNone}}

Answer JSON only:
{"status": "not_affected|affected|under_investigation",
 "justification": "<OpenVEX justification or null>",
 "impact_statement": "<one sentence>",
 "evidence": ["<oracle evidence ids>"],
 "doubts": ["<what would change your answer>"]}
