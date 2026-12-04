# Guest Chat implementation plan

Guest Chat uses the same governed Evidence Package service as the Unified MCP. It can acquire evidence from Approved Public and Private documents outside Personal. The browser receives checked answers and screened citations. Guest library permissions are separate from Chat permissions.

| Increment | Changes | Acceptance |
| --- | --- | --- |
| 1. Access and model release | Give Guest Chat a dedicated password and session. Apply the server-side source policy before discovery and before release. Separately authorize the provider operations that process Private evidence. | A Chat credential cannot open Private documents. Personal and unapproved records do not reach models, answers, or exports. Private model payloads fail closed until explicitly enabled. |
| 2. Governed retrieval and coverage | Reuse the Unified MCP service and release decisions. Keep four documents per package and run bounded follow-up batches within each turn. Surface incomplete coverage. | A fifth source can contribute evidence even when the first package contains several usable passages. Matching authorized requests use the same package logic. |
| 3. Sidebar and session | Put Knowledge Hub Chat below Knowledge Bases. Open a dedicated password-protected view with a visible transcript and follow-up context for the active session. Clear transcript and abort pending work on sign-out or expiration. | Guests see the correct navigation order, can ask a follow-up, and cannot restore a previous session after it ends. |
| 4. Word export | Export the already-released answer with its citations and limitations. Bind export to the active session and revalidate source authorization at download time. | The document matches the visible answer and does not run retrieval or generation again. Expired and revoked sessions cannot export. |
| 5. Verification | Run unit and HTTP tests, including Private and Personal-only fixtures, fifth-source coverage, session expiry, and export parity. Verify the configured provider and sign-in on a preview deployment before enabling Private egress in production. | Local checks pass and any unverified deployment checks are recorded. |
