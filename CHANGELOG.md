# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[semantic versioning](https://semver.org/spec/v2.0.0.html) — with one addition that matters
more than the rest:

**A resource value, an operation value, a credential name or a node name is never renamed
in a minor release.** Those strings live inside other people's saved workflows, and changing
one silently breaks the workflow and detaches its credentials. When such a rename becomes
unavoidable it is a major version, and this file says exactly what to change and where.
Below 1.0.0 that slot is the minor number, which is what semantic versioning reserves it for,
and a release that renames or removes anything says **action required** in its heading.

## [0.6.1] — 2026-12-22

### Added

- **Lesson → Add Comment to Answer** sends files with the comment. Name the binary fields in
  **Input Binary Fields**, up to 5 files of up to 5 MB each; the node checks both limits before
  sending. Left empty, the request is the same as before. In the Tech API specification since
  December 2026; checked offline, not on a live school.

### Changed

- **Lesson → Set Answer Status**: the descriptions now say that Viewed works for a homework answer
  too. It marks the comments of the answer as read and leaves the status of the answer alone.
  GetCourse used to refuse this pair; the node never blocked it, so nothing changes in the request.

## [0.6.0] — 2026-11-12

### Added

- **Call → Get Many** (`GET /call/get-calls`, in the Tech API specification since November 2026):
  the calls of the account, newest first, each with its manager, result, `description`,
  `comment` and the phone calls it was made of. Options: **Created After**, **Created Before**,
  **Manager** and **Offset**. Dates go out as `YYYY-MM-DD HH:MM:SS` in the workflow time zone;
  GetCourse refuses an ISO date there. A call made during a long read shifts the rows by one, and
  the row that would come twice is dropped. The old description can now be read before Set
  Description replaces it.
- **Webinar → Get Stats** (`GET /webinar/get-webinar-stat`): one item per participant of a
  launch, with `webinarId` and `launchNumber`. **Include** asks for presence, comments, clicks on
  sales blocks, orders and payments; Options also take a launch number, a webinar date range and
  Offset. Without a launch number GetCourse takes the latest launch, and the node keeps that
  launch for every further page of the same read.
- **Webhook → Get Many** (`GET /list-uri`): what the developer key is subscribed to, in every
  school it is used in, with `account`, `uri`, the event pair and its name. It answers outside
  the usual envelope, as `set-uri` does; the transport now passes on what stands beside
  `success` in such an answer, and `set-uri`, which has nothing there, answers as before.
- **Webinar → Get Many** has **Type** (live or automatic) and **Offset** under Options, and
  **Return All** and **Limit**. Return All is on by default, so a workflow saved before keeps
  reading every webinar. It reads 1000 webinars a request.

### Changed

- The descriptions that said the API cannot list calls or webhook subscriptions now point to the
  new operations.
- Checked read-only through the compiled node on a live school: every new read and option above.
  No operation, resource or credential was renamed or removed.

## [0.5.0] — 2026-11-12

### Added

- **Custom API Call** — a resource with one operation that calls any Tech API method by its
  path: GET or POST, query parameters and body as JSON. It is for a method the node does not
  cover yet. The node attaches the key itself and sends the request only to the account address
  in the credential: the path is refused if it carries a scheme, a host, a query string, a
  `.` or `..` segment or an escaped character. Arrays in the query go out as `key[]=1&key[]=2`,
  the form GetCourse reads. **Full Response** returns the whole answer — `status`, `message`,
  `code`, `errors`, `data` — instead of `data` split into items. The credential still has no
  `authenticate` block, so it is still not offered in the HTTP Request node.
- **Offset** under **Options** on Offer → Get Many, Offer → Get Many Tags and Order → Get Many
  Tags. With Return All off it reads Limit rows from that point, so a long list can be read in
  parts; with Return All on it reads from that point to the end.
- **Fields** under **Options** on Offer → Get Many: the offer keys to keep, comma-separated, in
  any case. Each offer is trimmed as its page arrives, so a long list no longer has to hold
  every offer's products and params in memory.

### Fixed

- **Return All stopped at 50 000 rows.** The paging walk refused to go past 500 pages of 100 and
  failed with «More than 50000 rows to read», so Offer → Get Many, Offer → Get Many Tags and
  Order → Get Many Tags could not read a school with more rows than that at all. The ceiling
  was there to stop a server that ignores the offset from being read forever; the walk now
  checks for exactly that — a page that opens with the same row as the one before — and fails
  on the second request instead of the 500th. The page ceiling is still there as a last resort,
  at 20 000 pages.
- **Offer lists are read 250 rows a page instead of 100**, which reads a long list in less than
  half the requests.
- **A path GetCourse has no method for** is reported as such. It used to be blamed on a custom
  domain or a proxy.

## [0.4.2] — 2026-10-13

### Changed

- **Webinar → Add Comment returns the new comment's ID.** The Tech API specification now
  answers `data: {comment_id, result}`, where it used to document an empty envelope. The output
  keeps `success`, `webinar_id` and `moderator_id` and adds what GetCourse sent, so `comment_id`
  can go straight into Moderate Comment. Before this, an answer with `data` replaced the three
  fields instead of joining them.
- **`result: false` is an error.** GetCourse can accept the request and still report the
  comment as not added; the operation used to pass that on as a success.
- **A private reply without the participant is refused before the request.** The specification
  makes Reply to User ID and Reply to User Type mandatory once Is Private Reply is on, and names
  where both come from: `webinar_user` in the Webinar Comments event. Reply to User Type is
  documented as 1 or 2; its description now says so instead of saying the specification gives
  no values.

## [0.4.1] — 2026-09-30

### Changed

- **Channel 6 is called GetCourse Mobile.** The Tech API specification now names it so instead
  of Chatium, and the Transport list of «Входящие» and HelpDesk replies follows. The value is
  still `6`, so a saved workflow keeps sending over the same channel.
- **The note on Offer → Get and Get Many lists six product types**: `simple`, `training`,
  `groups`, `promo_code`, `user_balance`, `virtual_balance`. The specification dropped the other
  seven from `products[].type` in the same revision. No operation, field or default changed.

## [0.4.0] — 2026-09-29

### Added

- **School → Get Many Mailings** (`GET /common/get-mailing`): the school's mailings, newest
  first, filtered by category, mailing IDs, parent mailing, part of the title, channel and type.
  **Include Settings** adds each mailing's sending settings under `params`.
- **School → Get Mailing Stats** (`GET /common/get-mailing-stat`): one row per mailing with its
  counters — recipients, sent, viewed, clicked, answered, errors, unsubscribed and the rest —
  under the same filters but the parent and the title.
- **School → Get Mailing Content** (`GET /common/get-mailing-content`): the subject, the HTML
  body and the files of one mailing. `files` comes parsed; the string GetCourse sent is kept as
  `files_json`.

The three methods appeared in the Tech API specification in September 2026. Both lists read
pages of 1000, the most GetCourse allows, and drop a row that comes back twice when a new
mailing shifts the pages during a long read. Mailing IDs go out as `ids[]=…`: GetCourse answers
a server error to a comma list and to a repeated `ids`.

### Fixed

- **A 404 now says what GetCourse did not find.** The reason the server gave, such as «Mailing 12
  is not found», was dropped for a 404 and replaced by a guess about a wrong ID or a missing
  method; the guess now stands in only when GetCourse gives no reason.
- **The package passes n8n's community package scanner.** GetCourse Trigger re-threw the error of
  a failed subscription from a `catch` block, which the scanner refuses whatever an
  `eslint-disable` comment says. It lets the error travel on through `try/finally` now. Nothing
  changes for a workflow: a subscription that fails half-way is still rolled back, and the error
  shown is still GetCourse's.

## [0.3.0] — 2026-09-26

### Added

- **User → Update Purchase** (`POST /userproduct/update-fields`): the start and finish dates,
  the period type and the responsible teacher of a purchase, named by the `id` that Get
  Purchases returns. GetCourse refuses dates in any form but `YYYY-MM-DD HH:MM:SS`, so the
  node converts them in the workflow's timezone. A blank field leaves the value alone;
  **Fields to Clear** empties a date or removes the teacher.
- **User → Change Scale Points** (`POST /user/edit-scale`): adds points to an achievement scale,
  or takes them away with a negative number. Whole numbers only, and the user by numeric ID,
  as the specification has it.
- **School → Get Scale Results** (`GET /common/get-scale`): every user's points on every
  achievement scale, paged by a thousand.

### Fixed

- **A request GetCourse refuses now says why.** The GetCourse node dropped the reason the
  server gave, so a refused request read only «The request did not pass validation.» while
  GetCourse had answered, for example, «Неправильный формат поля start_at.». The reason is in
  the error description again, below the server's own message.

## [0.2.3] — 2026-09-23

### Changed

- **Examples and notes no longer carry concrete counts, timestamps or identifiers.** A webhook
  timestamp, a lesson-answer ID, a birthday and a Telegram chat ID are now plain placeholders,
  and the notes on personal managers, export sizes and webhook deliveries describe the
  behaviour without figures. No operation, field or default changed.

## [0.2.2] — 2026-09-10

### Fixed

- **The custom-field picker no longer asks you to fill the form before it will help you fill
  the form.** It read the account's fields from the user or the order the operation names, so
  it refused to open with «Name a user first» until that identifier was filled in — and an
  identifier written as an expression, which is the normal case in a workflow, cannot resolve
  while the editor is merely open, so the picker failed on nodes that were configured
  correctly. It now reads the account-wide dictionary instead and depends on nothing else on
  the panel. The IDs are the same numbers; nothing saved needs changing.

- **The user-field picker no longer spends from the export budget.** The account dictionary
  lives on the Import/Export API and is counted against the hundred requests per two hours a
  school shares between all its integrations, so the picker now tries the Tech API first,
  where nothing is metered: `get-personal-managers` takes no parameters and answers full user
  records, and any one of them serves as the sample `get-custom-fields` insists on naming.
  Which person is asked makes no difference — the answer describes the account, not them,
  which was checked against the dictionary field for field. Deleted records are skipped and
  an `admin` is preferred, because that list is whoever the school configured as a personal
  manager rather than its whole staff: it can mix admins, teachers and plain users, hold a
  single person, and leave out the account owner. An account with no personal managers at
  all, or a credential without a developer key, falls back to the dictionary.

  **Order fields still use the dictionary**, because there is no way to obtain a sample order
  without one. That call is now remembered for two minutes rather than one, which turns a
  session of opening and closing a node into a single request. Two rather than more because
  n8n's own **Refresh List** action, in the ⋮ menu beside the field, cannot reach past the
  memo — the request it makes looks identical — and a refresh that does nothing for five
  minutes reads as a broken button.

## [0.2.1] — 2026-09-10

### Changed — action required

- **One credential type, and it is the Tech API one.** 0.2.0 merged the two the wrong way
  round: it kept `getCourseApi` and carried the Tech keys into it, leaving three key fields
  where there are only two keys. `getCourseApi` is now gone and `getCourseTechApi` — shown as
  **GetCourse API** — is the only credential, carrying exactly the school key and the
  developer key. The GetCourse Legacy node uses the school key as its own: GetCourse
  documents «ключ АПИ школы» and the secret key under Профиль → Настройки аккаунта → АПИ
  separately, and in practice they are one value.

  **If you are on 0.1.0 or 0.2.0 and use the GetCourse Legacy node**, open it, select or
  create a **GetCourse API** credential and fill in the **School API Key** — the same value
  you had as the Secret Key. Credentials of type `getCourseTechApi` created in 0.1.0 keep
  working and only need that one field filled in to drive the Legacy node too.

  This ships as a patch rather than a minor release, against the rule at the top of this
  file, because it withdraws a change that stood for less than a day: relative to 0.1.0 it
  restores the credential type 0.2.0 removed.

## [0.2.0] — 2026-09-09

Superseded by 0.2.1 within a day: the credential merge went the wrong way round. Do not use
this version — 0.2.1 carries the same fixes.

### Changed — action required

- **The two credential types are now one.** Merged the wrong way round; see 0.2.1. Both APIs address the same account with the same four
  address fields, and the school key the Tech API asks for is, in practice, the
  account Secret Key the other credential already held — so filling all of it in twice bought
  nothing.

  **If you use the GetCourse node or the GetCourse Trigger**, open each of them after
  upgrading, select or create a **GetCourse API** credential, and fill in the **Developer
  Key** — n8n never hands a stored password back, so the keys have to be entered again. Leave
  **School API Key** empty unless your school issued one separately from the Secret Key.
  Workflows using only the GetCourse Legacy node are unaffected: that credential kept its
  name and its fields.

  Separating duties still works, and this is why both key fields are optional: a credential
  holding only a developer and a school key drives the GetCourse node and can export nothing,
  while one holding only the Secret Key drives the Legacy node.

### Fixed

- **The credential Test button.** On the Tech credential it refused with «This credential is
  configured to prevent use within an HTTP Request node» — the pinned Allowed HTTP Request
  Domains field, which on some n8n versions blocks the credential's own test as well as the
  HTTP Request node. The credential no longer declares an `authenticate` block at all, so n8n
  neither offers it in an HTTP Request node nor injects that field, and the transports attach
  their own authentication.
- **What a failed test says.** n8n reads a credential's `responseSuccessBody` rules only on a
  successful response, so every rejection arrived as a bare HTTP status — `Forbidden`,
  `Found`, `ENOTFOUND` — and the explanations written for them were unreachable. Both kinds of
  rule are now present, and a rejected key, a wrong address and an account that redirects to
  its own domain each say so.
- **A pasted account address.** Typing or pasting `myschool.getcourse.ru`, or the whole URL,
  into **Subdomain** silently became `myschoolgetcourseru` and failed to resolve. Everything
  from the first dot on is now dropped, as it always should have been.
- **An empty account address** made the test request `https://` and reported the single word
  `ENOTFOUND`. It now names an address that cannot resolve, so the message says what is wrong.

### Added

- **A picker for custom fields in the GetCourse node.** `Update Custom Fields` asked for a
  bare numeric field ID because the Tech API publishes no dictionary of them. It turns out
  `Get Custom Fields` is one: it answers keyed by field ID, carries the name beside each
  value, and lists every field the account defines rather than only the filled ones. The
  picker reads it from the user or the order the operation already names, so fill that
  identifier in first. Typing an ID by hand, or supplying one by expression, still works.

  The two endpoints behind it answer different shapes — the user one an object keyed by field
  ID, the order one a plain array — which is worth knowing if you read them yourself: the user
  operation emits a single item carrying every field, the order operation one item per field.

## [0.1.0] — 2026-09-06

First public release. The package was written against GetCourse's own documentation and
then reconciled against the live service, so where the documentation and the service
disagree, the code follows the service and says so in a comment at the point it matters.

### Added

- **GetCourse** node for the Tech API (`/pl/api/v1`): users, orders, offers, school
  dictionaries, dialogs, HelpDesk tickets, lessons, webinars, calls and event
  subscriptions.
- **GetCourse Legacy** node for the account Import/Export API: importing users and orders,
  changing an order's status, replacing a user's groups, the custom-field dictionary, the
  group list, and the four exports — users, group members, orders, payments.
- **GetCourse Trigger** node, taking events either from a GetCourse process using the
  «Вызвать URL» operation or from a Tech API `set-uri` subscription it manages itself.
- **GetCourse Account API** credential (the account secret key) and **GetCourse Tech API**
  credential (developer key plus school key), both able to address an account either by its
  GetCourse subdomain or by a custom domain.

### Notes

- The node interface carries Russian alongside English, which n8n's verification guidelines
  do not permit ("Both the node interface and all documentation must be in English only").
  That is a deliberate choice for now — GetCourse is a Russian-market platform — and it is
  reversible: descriptions are not identifiers, so translating them is a minor release that
  breaks nobody's workflow.
- Published from GitHub Actions with an npm provenance statement, which n8n has required of
  submitted nodes since 1 May 2026.

[0.5.0]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.5.0
[0.4.2]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.4.2
[0.4.1]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.4.1
[0.4.0]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.4.0
[0.3.0]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.3.0
[0.2.3]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.2.3
[0.2.2]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.2.2
[0.2.1]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.2.1
[0.2.0]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.2.0
[0.1.0]: https://github.com/zenland-dev/n8n-nodes-getcourse/releases/tag/0.1.0
