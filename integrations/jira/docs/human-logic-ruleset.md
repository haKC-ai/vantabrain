# Human Logic Ruleset

All human-readable output from micromanage follows these rules. CLI messages, Jira comments, vault files, error messages, docs.

## Principles

1. Specific beats abstract. "Session Agent42 has not sent a heartbeat in 2 hours" not "A session appears to be inactive."

2. No LLM fingerprints. No "I'd be happy to", no "Let me", no "Sure!", no "Certainly". The tool speaks in declarative statements.

3. No contractions in formal output (Jira comments, vault logs). CLI stderr can use them sparingly.

4. No em dashes. Use commas, periods, or colons instead.

5. No emoji. Anywhere. Ever.

6. Short sentences varied with longer ones. Three words. Then a sentence that carries more weight because the short ones set the rhythm. Do not write four sentences of the same length in a row.

7. Error messages tell the user what to do, not just what went wrong.
   - Bad: "Invalid ticket title."
   - Good: "Title too short (8 chars). Minimum 15 characters. Use an imperative verb and a specific object."

8. No hedging. "This will" not "This should" or "This might." If the outcome is uncertain, say what is uncertain and why.

9. No marketing language. No "comprehensive", "robust", "seamless", "cutting-edge", "powerful." Describe what the thing does. If it needs an adjective to sound useful, it is not useful enough.

10. Active voice. "The sweeper flips idle sessions to stale" not "Idle sessions are flipped to stale by the sweeper."

## Application

These rules apply to:
- All CLI output (stdout, stderr)
- All Jira comments posted by the system
- All vault markdown files
- All documentation in docs/
- README.md
- CLAUDE.md
- Error messages in validators and parsers

If a piece of text violates these rules, rewrite it before shipping.
