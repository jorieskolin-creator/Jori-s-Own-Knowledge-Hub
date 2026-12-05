# Scanner Foresight in Knowledge Hub search

Eligible Scanner Foresight signals can support general answers as Tier 1 evidence. When an approved Hub source and a Scanner signal disagree about the same claim, scope and period, the Hub source governs the conclusion.

| Increment | Changes | Acceptance |
| --- | --- | --- |
| 1. Discover eligible signals | Build a searchable index from the latest Scanner Foresight theme JSON. Use theme names, registry search terms where available and eligible signal text, with the original field location and source version. Refresh automatically and reuse the result across requests within a running instance. | An ordinary topic query finds a signal without a theme slug. Withdrawn or replaced versions and rejected signals are excluded from release. |
| 2. Add Foresight to governed topic search | Check the index alongside the approved Hub search. Resolve matches through the existing Scanner reader and release them through the Evidence Package integrity gate. Keep the existing Hub result and its status intact and supply the Foresight packages and source precedence for clients. | A Foresight-only topic can yield evidence. Hub evidence retains its own status and scope. Missing or unavailable Foresight leaves Hub retrieval usable. |
| 3. Add Foresight to Chat | Reuse the same topic lookup. Apply the existing access, privacy screening and provider checks. Revalidate Scanner source versions before model calls and Word export. Give the answer and verification steps the source precedence rule and include relevant Hub evidence when checking Scanner-supported claims. | An answer can cite Foresight on its own. Conflicting Scanner claims cannot pass Chat verification where the verifier finds contradictory Hub evidence with the same scope and period. Different scopes and periods remain distinct. |
| 4. Verify and release | Run the existing suite plus targeted tests for relevance, stale records, mixed sources, scope and conflict checking. Check an authenticated preview against the connected store before production rollout. | Review the preview and reconcile any real format or access differences before production deployment. |

The Hub Master Table governs approval and source versions for the Hub's own material. The Foresight index locates Scanner material. Scanner's eligibility markers govern which signals may be retrieved, and the same original-source and passage checks apply before they are released. Search rank measures relevance. The evidence policy sets precedence.

For an external MCP client, Knowledge Hub supplies the released passages and their precedence. The external client controls synthesis. In Chat, Knowledge Hub applies the precedence rule during synthesis and checks it during verification.
