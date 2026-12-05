# Knowledge Hub Chat release review

## Release decision

Chat is available with the configured Chat password. Production answers and Word reports use approved Public sources. Private evidence, PDF uploads, and Gemini fallback remain outside the current release.

## Guest Chat candidate

The Guest and Admin sidebars link to Knowledge Hub Chat below Knowledge Bases. A configured `GUEST_CHAT_PASSWORD` selects the new Chat scope and invalidates older Chat cookies. The Chat password must differ from the Guest and Admin passwords. With no Guest Chat password, the existing Public Chat credential still works.

Guest Chat uses the same governed retrieval service as the Unified MCP. It excludes Personal before ranking, limits each retrieval call to four sources, and can retrieve up to three distinct four-source batches per turn within its search deadline. It shows a limitation when eligible candidates were left unexamined. Citations use pseudonymous source labels and page or section locators.

The transcript lives in memory in the active Chat view. It clears on conversation exit, tab navigation, refresh, sign-out, or the existing 30-minute session expiry. Word exports render the checked answer using a session-bound encrypted receipt and recheck source approval and source versions. A new model call is unnecessary. The receipt and transcript are never written to document storage.

Chat adds source details after answer verification. Public citations open in the library viewer. The published Master Table Summary appears for a signed-in library Guest or Admin according to their document access. An Admin can open cited Private library documents through a protected link. Scanner Foresight citations open the cited signal in the Knowledge Base viewer with a Guest or Admin library session.

## Implemented controls

| Boundary | Control |
| --- | --- |
| Sign-in | The Full_Access_Chat password produces a dedicated, short-lived signed session. Private Blob stores opaque revocation and quota state through origin reads and conditional writes. The Chat session is rejected by existing document, guest, admin and Master Table endpoints. The existing Public viewer keeps its current behavior. |
| Retrieval | Only current Approved sources in the published Master Table are eligible. The Public scope excludes Personal before ranking. The Chat path rechecks publication and source ETags at retrieval, before model use and before answer or report release. Report and Chat citations show pseudonymous source labels and locations. |
| Input and output | Local identifier checks precede provider calls. The configured moderation provider checks requests before retrieval, then assesses screened passages and the generated response. The model verifier checks claim support and disclosure. Reproduce-document requests, long verbatim overlap and cumulative per-source copying are restricted. |
| PDF | The upload feature remains disabled in production. The implementation limits uploads to two PDFs subject to a 4 MB multipart limit, 40 pages each, and extraction quotas. A child process without ambient credentials parses text in memory and is killed on completion, error, deadline, or cancellation. Neither original files nor extracted text enter the Hub catalogue or persistence. Image-only pages are reported as a limitation. |
| Word | A generated Office document is rendered locally through WebAssembly and counted before download. The reference-renderer maximum is 25 pages. The download control reports errors beside the answer and provides a save link when the file is ready. Citation links use the Knowledge Hub viewers. Protected citations in a saved report use opaque links that require an Admin library session. |
| Usage | Chat accepts up to five questions per minute per session, 15 per minute per IP, and 30 per UTC day per session and per IP. One request can run per session. The shared daily allowance reserves €0.50 per accepted question against a €30 default, including questions that fail after acceptance. These are internal reservations. Word downloads use a separate request allowance. |

## Server configuration

| Setting | Purpose |
| --- | --- |
| FULL_ACCESS_CHAT_PASSWORD | Existing password used to sign in to Chat. |
| GUEST_CHAT_PASSWORD | Separate credential selecting the Guest Chat scope. |
| SESSION_SECRET | Existing Knowledge Hub secret used to sign sessions. |
| KNOWLEDGE_HUB_API_KEY | Existing key used for OpenAI moderation and answering over approved Public evidence. |
| CHAT_DAILY_BUDGET_MICRO_EUR | Optional override for the shared daily reservation allowance in millionths of a euro. The default is `30000000`. An environment using only the legacy `CHAT_DAILY_BUDGET_MICRO_USD` setting retains its configured reservation count. |
| CHAT_OPENAI_PRIVATE_ENABLED | When set to `true`, authorizes the configured OpenAI moderation, answer, and verification operations to receive screened Private evidence. Confirm the recipient's permitted data and retention settings before enabling. Gemini uses its separate existing route and data-class settings. |


## Verification and activation sequence

1. Check branch build and clean dependency audit. Run npm test. Use the synthetic fixtures to verify sign-in, rejected document routes, provider failover, PDF cleanup, output policy, and the Word 24/25/26-page boundary.
2. In an isolated environment, check host headers, Private Blob conditional-write behavior, logout revocation, child process restrictions, Word WASM assets and uncached download responses. Verify repeated and concurrent requests from different sessions.
3. Verify both providers using only synthetic prompts, including OpenAI moderation, the fallback refusal behavior and structured responses. Record the actual account, endpoint, permitted data classes, operational limits, training settings, cache controls and retention terms. The existing presence of a key does not substantiate those settings.
4. Run the full Chat Golden Standard with the expected outcomes in the operator runbook and seeded synthetic access cases. In Chat, check citation labels and locators instead of exposing original paths or source IDs. Verify expected abstentions and partial answers along with positive retrieval and answer quality.
5. Review outbound payloads, response headers, logs, tracing, failure paths, use across sessions, and exports. Include language-specific identifier misses and indirect identifiers in the privacy review. Treat the local pattern detector and model verification as complementary checks and establish whether the actual Private corpus meets the disclosure threshold before authorising it. Verify deployed PDF isolation before enabling attachments.
6. Fix and retest material failures. Record remaining limitations and the approval decision. Review changes to the current production scope before expanding access. Run the existing viewer and MCP checks after release.

## Reference material

- [OpenAI account data controls](https://developers.openai.com/api/docs/guides/your-data)
- [Google Developer API terms](https://ai.google.dev/gemini-api/terms) and [Google Cloud retention controls](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/zero-data-retention)
- [Vercel Functions limits](https://vercel.com/docs/functions/limitations) and [OWASP file upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
