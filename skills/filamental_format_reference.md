# Filamental File Format Specification

Complete reference for reading and writing Filamental node files. Load this when generating
or validating node files, not for general analysis questions.

**Terminology note:** "Project", "folder", and "world" all refer to the same thing, the
folder on disk containing a user's work. Use "project folder" as the default term here.

---

## Node File Structure

Each node is a Markdown file with YAML frontmatter. The frontmatter holds structured
metadata; the body below the closing `---` is the node's notes in free Markdown.

### Complete frontmatter schema

```yaml
---
id: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx   # UUID v4, see UUID section
name: Full human-readable name              # Node identity; also basis for filename
display_name: |-                            # OPTIONAL, multiline display on canvas
  First line of display name
  Second line of display name
type: entity_type_key                       # Must match a key in entity_types.json; a sub-type is type_key/subtype_key
status: active                              # always active
created: 2026-05-10T09:00:00.000Z          # ISO 8601 with Z timezone
modified: 2026-05-10T09:00:00.000Z         # Same as created for new nodes
modified_by: claude                         # Use 'claude' when generating
version: 1                                  # Integer; start at 1 for new nodes
properties:
  key: value                                # Custom metadata, see Properties section
  another_key: another_value               # Or write {} if none
relationships:
- target: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx   # UUID of connected node
  type: connector_type_key                         # Must match a key in connector_types.json
  direction: none                                  # none | outgoing | incoming | bidirectional, see Arrow direction
  label: short descriptive label                   # OPTIONAL, labels this specific connection
  influence: normal                                # normal | weak | none (UI shows the last as "Weakest", see Labels vs Keys)
  properties: {}
attachments: []                             # Always empty when generating; user adds via UI. Not scriptable, see Known Quirks
composition_mode: atomic                    # Always atomic for standard nodes
child_view_id: ''                           # Always empty string for standard nodes
has_notes: true                             # true if markdown body is non-empty; false if blank
---

Node notes in Markdown here.

Paragraphs, bullet lists, bold text, and headers are all supported.
Wikilinks [[Node Name]] are supported. They are hyperlinks to another node's page, and
resolve whenever the linked name matches an existing node in the world. A wikilink does
not create a connector: connectors are declared deliberately, in the `relationships`
block above or by drawing one on the canvas.

Leave the body blank only if there is genuinely nothing to say about this node yet.
Populated notes make the world significantly more useful for both the user and for AI
analysis.
```

---

## Arrow direction

`direction` on a relationship takes exactly one of four values. Anything else is invalid: the app cannot render it, so it draws as a plain line and the arrow you asked for silently does not appear.

| Value | What is drawn |
|---|---|
| `none` | A plain line, no arrowhead (default) |
| `outgoing` | Arrowhead at the **target** end |
| `incoming` | Arrowhead back at the **source** end |
| `bidirectional` | Arrowheads at both ends |

**These are written relative to the relationship's own source and target.** The source is the node whose file the relationship lives in; the target is the `target:` UUID. So `outgoing` means "points away from the node this block is written in".

This has a consequence worth understanding, because it is a common source of mistakes.

The same arrow has two equally valid encodings. An arrow pointing from A to B can be written as `outgoing` in A's file, or as `incoming` in B's file. Both draw the identical line on screen. Which one a given world uses depends purely on which node the user happened to drag from when creating the connector, and that is invisible once drawn.

Therefore:

- **Never conclude a node has no outbound links just because its own file lists none.** The arrows may be recorded in the other nodes' files. To see everything touching a node you must look at both directions.
- **Never assume the file a relationship lives in is the "from" end.** It is only the storage location.
- When reading connections through the `get_connections` tool, the `direction` it returns is already flipped for you and is stated relative to the node you asked about, matching what the user sees. Its `stored_on` field tells you which file holds the record, and is relevant only if you are editing that file directly.

---

## UUID Requirements

All `id` fields must be valid UUID v4. The format is:

```
xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
```

Where:
- The `4` in position 3 is a literal `4` (version indicator)
- The first character of position 4 (`y`) must be one of: `8`, `9`, `a`, `b`
- All other positions are random lowercase hexadecimal characters
- Total structure: 8-4-4-4-12 characters separated by hyphens

**Generate properly.** Do not abbreviate, truncate, or construct UUIDs by hand from
memorable patterns. Every node in a world must have a globally unique id.

**Relationship integrity is critical.** Every `target` UUID in a relationships list must
correspond to an `id` that either:
- Already exists in the world folder (a node you read at session start), or
- Is being created in the same batch as the node referencing it

Before writing any batch of nodes, scan every `target` value and confirm it resolves.
A relationship pointing to a UUID that doesn't exist will appear as a broken connection
in Filamental.

---

## Filename Convention

A filename derives from the node's `name`, never its `display_name`.

**Derivation rules:**
- Letters, digits, hyphens and underscores stay as they are
- Every other character becomes an underscore: spaces, dots, slashes, brackets, `$`, `&` and the rest
- Underscores at the start and end are trimmed, and several in a row are fine
- If the name is taken in that folder, add `_1`, `_2` and so on

**Examples:**

| name | filename |
|---|---|
| `Dept of Energy Philippines` | `Dept_of_Energy_Philippines.md` |
| `Minister of Infrastructure - V. Harkov` | `Minister_of_Infrastructure_-_V__Harkov.md` |
| `Bank Account Nicosia $4.2M` | `Bank_Account_Nicosia__4_2M.md` |
| `American Bitcoin (ABTC)` | `American_Bitcoin__ABTC.md` |

Filamental resolves nodes by `id`, not by filename, so a slightly imperfect filename still
works. The important thing is uniqueness and no invalid filesystem characters.

---

## Labels vs Keys: Critical Distinction

Every type in Filamental has two identifiers:

| What | Where it appears | Example |
|---|---|---|
| **Key** | Node file `type:` field, connector `type:` field | `distribution`, `money`, `controls` |
| **Label** | UI display, user conversation | `Distribution`, `Money`, `Controls` |

The same key/label split applies to the `influence` field on individual relationships: the
file always stores `normal`, `weak`, or `none`; the UI shows that last one as "Weakest." A
user talking about "the weakest tie" or "weakest influence" means `influence: none` in the
file, never write a literal `weakest` value, it isn't part of the schema.

In current Filamental projects, keys and labels are typically close or identical. They
can still diverge, particularly in older projects or when a user has customised the
label after the key was set. The principle always applies: a user describes what they see
(the label); node files require the key.

**Always use keys in files. Always use labels in conversation.**

A user asking to "connect these with the Money connector" requires `type: money` in the
file, not `type: Money`, not `type: "Money"`. Look up the correct key from the
`connector_types.json` read at session start. Never assume the key matches the label
exactly without checking.

Build a key↔label map at the start of every session and resolve in both directions.

---

## entity_types.json Structure

```json
{
  "type_key": {
    "colour": "#hexcolor",
    "default_properties": {},
    "icon": "sphere",
    "label": "Human-readable label shown in UI",
    "subtypes": {}
  }
}
```

**Key points:**
- `type_key` is the value used in node frontmatter `type:` fields, always a lowercase key,
  never the label string
- `icon` is one of: `sphere`, `cube`, `cylinder`, `cone`, `tetrahedron`, `octahedron`, `torus`,
  `dodecahedron`
- `subtypes` holds the sub-types, keyed the same way: `{ "employee": { "label": "Employees",
  "colour": "#hexcolor" } }`. A node of one carries both keys, `type: person/employee`
- Each type is a folder on disk, named after its label, and a sub-type is a folder inside it:
  `People/Employees/`. Moving a note's file to another folder changes its type
- `default_properties` is **retired**. It is still written, always `{}`, and read by
  nothing. Properties are project-wide now, in `.filamental/properties.json`
- The `unclassified` type is always present as a fallback; use it only when nothing else fits

**When scaffolding a new project**, choose type keys that are short, lowercase, and meaningful:
`person`, `company`, `account`, `document`, `system`, `process`, `location`. Avoid generic
names like `type_1` or `node`: they lose meaning as the world grows.

---

## connector_types.json Structure

```json
{
  "connector_key": {
    "colour": "#hexcolor",
    "directionality": "none",
    "label": "Human-readable label shown on connections",
    "rest_length": 150,
    "subtypes": {},
    "thickness": 1,
    "trigger": null
  }
}
```

**Key points:**
- `connector_key` is the value used in relationship `type:` fields, always a key, never
  the label string
- `rest_length` is still written, and no longer sets the spacing: `physics_attraction` does.
  Leave it at 150
- The `universal` connector type is always present as a general-purpose fallback
- `style` can be `solid` or `dashed` (optional field; defaults to solid when absent)
- `physics_attraction` (optional) controls how close this connector holds its nodes: a whole
  number from 1 (tightest) to 5 (loosest), 3 when absent
- `directionality` is only the arrow the app offers by default when someone draws this
  connector by hand: `unidirectional` an arrow, `none` a plain line. What is drawn is each
  relationship's own `direction`, so the two can differ

**`thickness` vs `physics_attraction`: do not conflate these.** `thickness` is a pure
rendering property: it controls how bold the line looks and has no effect on the physics
simulation whatsoever. `physics_attraction` is the property that actually changes how hard a
connector type pulls its two nodes together in 2D, 3D, and Dark Energy layouts. A connector
can be visually bold (`thickness: 2`) but physically loose (`physics_attraction: 5`), or the
reverse, they're independent. If a project's graph looks correctly weighted at a glance but
doesn't cluster the way the underlying facts would suggest once Dark Energy or 3D is turned
on, check `physics_attraction` before assuming the type design is wrong; it's a very common
oversight to set `thickness` per connector type for visual clarity and never touch
`physics_attraction` at all, leaving every connector at the same default pull.

**`influence` is the equivalent per-edge control**, set on the individual relationship
rather than on the connector type. This is what lets two edges of the *same* connector type
behave differently, for example, two `money` edges where one represents a genuinely large,
well-evidenced transaction (`influence: normal`) and the other is a thin or largely
structural reference (`influence: weak`). Layering per-edge `influence` on top of per-type
`physics_attraction` is the combination that produces a graph where the physical layout
actually tracks the strength of the underlying facts, rather than every edge of a given type
pulling identically regardless of how significant it is.

**`influence` is its own Labels vs Keys case.** The value stored in the node file is one of
`normal`, `weak`, or `none`: write exactly that in the YAML, `none` is the correct key for
the bottom of the scale. The UI displays that bottom value as "Weakest" rather than "None,"
purely so a user reads it as the least-strength point on a scale rather than a binary
off/on. When a user asks for "the weakest setting" or similar, that means `influence: none`
in the file, don't write a literal `weakest` value, it doesn't exist in the schema.

`influence` describes attraction strength only, it says nothing about whether a
relationship is real or significant. `normal`, `weak` and `none` are three points on one
spectrum (full pull → reduced pull → barely any pull); `none` does not mean "no
relationship" or "ignore this edge," it means the edge is fully present, drawn, and
traceable, but pulls its two nodes together only minimally in the layout. A common
legitimate use of it is a real, worth-recording connection that would otherwise distort the
physics if it pulled at full strength, an administrative or reference-only link between two
nodes that are each already well-anchored elsewhere. Don't use it as a substitute for
judging an edge unimportant; the label and connector type still carry that meaning.

**When scaffolding a new project**, name connectors by relationship semantics, not by
visual properties: `owns`, `controls`, `supplies`, `depends_on`, `funds`, `related_to`.
The label can be more descriptive; the key should be short and unambiguous. Assign
`physics_attraction` at the same time you assign labels, connectors carrying the domain's
real signal should pull harder than administrative or structural ones.

---

## positions.json

Stores the x/y/z canvas coordinates of each node, keyed by node UUID:

```json
{
  "node-uuid-here": { "x": 225, "y": 410.8, "z": 0 },
  "another-uuid":   { "x": -75, "y": 57.6,  "z": 388.6 }
}
```

**Reading positions:**
- All `z: 0` → project is being worked in 2D mode
- Varied z-values → project is in 3D mode; the spread indicates how much depth the user
  has applied
- Nodes with similar x/y/z values are spatially close on the canvas. This can indicate
  intentional grouping even if no formal relationship connects them
- A node at approximately (0, 0, 0) or at the centroid of the coordinate range is
  likely the central anchor of the graph

When writing new nodes, you do not need to write entries to `positions.json`: Filamental
places new nodes automatically, as soon as it sees them.

---

## world.json: The Default

Start from this when creating a new world. The user can adjust physics settings in the
app once the world is open.

```json
{
  "appearance": {
    "connectorLabelWidth": 160,
    "degreeScaling": true,
    "gridFloor": true,
    "nodeFontFamily": "",
    "nodeMaxWidth": 432,
    "rightPanelSections": [
      {"id": "notes", "visible": true},
      {"id": "relationships", "visible": true},
      {"id": "type_properties", "visible": true},
      {"id": "attachments", "visible": true},
      {"id": "metadata", "visible": true}
    ],
    "textLabels": true
  },
  "forces": {
    "expansion": 50,
    "gravity": 0
  },
  "physics": {
    "clustering": 10,
    "damping": 0.4,
    "gravityWell": false,
    "physicsOnNavigation": false,
    "repulsion": 50
  },
  "vault": {
    "auditLogEnabled": false,
    "backupRetentionDays": 7,
    "defaultFolder": ""
  }
}
```

**A note on the `"vault"` key name.** Current terminology calls a Filamental project a
"project" or "folder", not a "vault", but the `world.json` schema still uses `vault` as
the internal key for this settings block, and `colour` (not `color`) throughout both
`entity_types.json` and `connector_types.json`. These are fixed schema field names, not
terminology choices, and should never be renamed as part of a terminology or spelling pass
over a project's content, the app reads these exact key names. Update prose, labels, and
node content to current terminology and spelling conventions freely; leave schema keys
alone.

---

## Properties: Guidance for Writing

Properties are key-value pairs. Keys are strings, and **every value is a string too**.
Never write a bare YAML boolean: `active: true` makes the parser reject the whole file.
Write `yes` or `no` instead, which is what the app itself writes. Numbers and dates are
likewise stored as text, so quote anything YAML would otherwise reinterpret.

**The project has a register of properties**, in `.filamental/properties.json`: an ordered
list of `{ key, label, field }`, where `field` is one of `text`, `number`, `yesno`, `date`,
`choice`, `tags`, `link`, `email`, `phone`, `rating3`, `rating5`, `key`. It sits beside
`entity_types.json` and `connector_types.json` as the project's third vocabulary. Read it
and reuse its keys, because a property in the register is offered on every node and reads as
a proper field. A key the register lacks is added to it as `text` as soon as a note carries
it; to give it another `field`, add it to the register yourself.

`field` only says how the app reads and edits the string. It never changes the fact that the
stored value is text. Ratings carry their scale (`quality: 4/5`), so they read on their own.

A `default_properties` block on an entity type is **retired** and read by nothing. Files
still carry it, empty. Ignore it, and never write keys into it.

**Principle:** properties hold structured facts that are awkward to express in prose notes
but useful for quick reference, filtering, and AI analysis. Favour things that would go in
a table: dates, amounts, codes, identifiers, statuses, quantities, jurisdictions.

**Good examples by domain:**

Investigation world:
```yaml
# The entity type carrying individual claims/matters (e.g. "venture", "allegation", "matter")
properties:
  evidentiary_status: under_investigation   # e.g. proven | under_investigation | reported_pattern | alleged_unresolved
  amount: USD 2.1M
  period: "2024-2025"

# Person (political)
properties:
  role: Minister of Infrastructure
  appointed: "2017"
  nationality: Ukrainian
  party: National Progress Party

# Shell company
properties:
  jurisdiction: Cyprus
  incorporated: "2019-01-15"
  registered_capital: EUR 1000
  director: E. Harkov

# Bank account
properties:
  bank: Hellenic Bank Nicosia
  balance: USD 4.2M
  account_type: Corporate current
```

Operational/logistics world:
```yaml
# Distribution fleet
properties:
  fleet_size: "34 tankers"
  vehicle_type: Volvo FH series
  base: Manila
  operator: Mendoza Haulage

# Depot
properties:
  capacity: 12ML
  location: Manila
  status: operational
  owned_by: Petroval SEA

# System
properties:
  vendor: SAP
  product: S/4HANA
  deployment_status: Partial
  modules_live: Finance, Procurement
```

---

## Diagrams and Charts in a Page Body

Two kinds of fenced code block are drawn as pictures, anywhere in the body below the
frontmatter: a `mermaid` fence is a diagram and a `chart` fence is a chart. Filamental draws
them on the page, and in shared links, HTML downloads and PDF exports. The text in the file
is the picture: nothing about it is stored anywhere else. People edit them in the app's own
panels and never see the text, so the fence is the only way an AI writes one.

### Diagrams

````markdown
```mermaid
flowchart LR
  A[Idea] --> B[Plan]
  B --> C[Build]
```
````

- Write Mermaid 11 syntax.
- In shared links, HTML downloads and PDF exports, text Mermaid can't draw goes out as
  plain code rather than being dropped.

### Charts

A chart is a bar or line chart of the numbers in the fence, written as YAML:

````markdown
```chart
type: bar
title: Sales by quarter
x: [Q1, Q2, Q3]
x_title: Quarter
y_title: Units
y2_title: Margin (%)
series:
  - name: North
    values: [12, 15, 9]
  - name: South
    values: [8, 11, 14]
  - name: Margin
    values: [30, 28, 35]
    axis: right
```
````

| Key | What it holds |
|---|---|
| `type` | `bar` or `line`. Anything else is read as `bar` |
| `title` | The chart's title |
| `x` | The categories along the bottom, in order |
| `series` | One entry per series: `name`, and `values` with one number per category, in the same order as `x` |
| `axis` | On a series, `right` draws it against a second axis on the right, for numbers on a different scale. Leave it out for the left axis |
| `x_title`, `y_title`, `y2_title` | Optional titles for the bottom, left and right axes. `y2_title` shows only when a series uses the right axis |
| `legend` | `true` or `false`. Leave it out and the legend shows when there are two or more series |
| `labels` | `true` puts the number on every bar or point. Off by default |

- Only these keys are read. Colours, size and layout come from the page style, so don't
  add any.
- Write a blank value as `null`. A value that isn't a number, a formula among them, is
  read as blank.
- A chart is simple on purpose: one set of categories, bars or lines, two axes at most.
  For anything more, put the numbers in a table.

Every other fenced code block is left as code.

---

## Equations in a Page Body

Equations are LaTeX between dollar signs, as Obsidian, GitHub and Pandoc write them.
Filamental typesets them with KaTeX, on the page and in shared links, HTML downloads and
PDF exports. The LaTeX in the file is the equation: nothing about it is stored anywhere else.

An equation on a line of its own is a `$$` block, its dollar lines apart from the text
around them:

```markdown
The roots of a quadratic:

$$
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
$$
```

Inside a line of text, an equation goes between single dollar signs:

```markdown
A circle of radius $r$ has area $A = \pi r^2$.
```

- Write LaTeX maths as KaTeX reads it: `\frac`, `\sqrt`, `\sum`, `\int`, `^`, `_`,
  `\begin{pmatrix}`, `\begin{cases}`, `\text{}` and the rest. `\href`, `\url` and
  `\includegraphics` are off.
- An opening `$` sits against the text after it and a closing `$` against the text before
  it, and a digit never follows the closing one: "$5 and $10" stays a price. Write `\$`
  for a dollar sign the text might otherwise read as an equation.
- No blank line inside a `$$` block, and no backticks inside an equation.
- In shared links, HTML downloads and PDF exports, LaTeX KaTeX can't draw goes out as
  written rather than being dropped.

---

## Integrity Checklist

Run through this before finalising any batch of nodes. Do not skip it, broken UUIDs and
invalid type keys will cause silent failures in Filamental.

- [ ] Every `id` is a unique, properly formed UUID v4
- [ ] No two nodes in the batch share the same `id`
- [ ] No node reuses an `id` from an existing node in the world folder
- [ ] Every node `type` exactly matches a key in this world's `entity_types.json` (or `type/subtype`, both keys)
- [ ] Every relationship `type` exactly matches a key in this world's `connector_types.json`
- [ ] Every relationship `target` UUID resolves to either an existing node or a node in this batch
- [ ] `has_notes` is `true` if the markdown body is non-empty; `false` if blank
- [ ] `created` and `modified` are valid ISO 8601 timestamps with timezone
- [ ] Filenames are derived from `name` and contain no invalid filesystem characters
- [ ] No filename duplicates within the batch or with existing files in the world folder

---

## Complete Example Node

```
---
id: 3f8a2c1d-b7e4-4f9a-8d2e-1c5b9a7f3e6d
name: Meridian Holdings Cyprus
display_name: |-
  Meridian Holdings
  Cyprus
type: app
status: active
created: 2026-05-10T09:00:00.000Z
modified: 2026-05-10T09:00:00.000Z
modified_by: claude
version: 1
properties:
  jurisdiction: Cyprus
  incorporated: "2019-01-10"
  director: E. Harkov
  registered_capital: EUR 1000
relationships:
- target: 60aa8bfd-2c4c-4a2f-bc3a-43d6e85c53c5
  type: related_to
  direction: none
  label: beneficial owner (indirect)
  influence: normal
  properties: {}
- target: 9d4e7f2a-3b1c-4e8d-a5f6-2c7b8e9d1a3f
  type: data
  direction: outgoing
  label: transfers to
  influence: normal
  properties: {}
attachments: []
composition_mode: atomic
child_view_id: ''
has_notes: true
---

Shell holding company incorporated in Cyprus four months before the RD-2019-441 tender
publication. Director is E. Harkov, spouse of the Minister of Infrastructure.

Registered capital of EUR 1,000. No employees on record. Primary purpose appears to be
receipt and onward transfer of contract proceeds.

**Relationship to tender:** Harkov Construction LLC (the winning bidder) transferred
EUR 2.1M to Meridian Holdings within 90 days of contract award. No commercial rationale
on record.
```

---

## Notes on Fields Under Development

The following fields are present in all nodes but have limited current function. Include
them in generated files with these values and expect their role to expand in future
Filamental versions:

- `composition_mode: atomic`: always use this value
- `child_view_id: ''`: always empty string
- `metadata` in `world.json`: the audit log section will expand; leave defaults as shown

---

## Known Quirks

**Concurrent writes while the project is open live in the app.** If a user has the project
open in Filamental while you're also writing to the same folder, a save from the app and a
write from you can occasionally collide. The most visible symptom is a `.filamental/*.json`
config file (`entity_types.json`, `connector_types.json`, `world.json`) that reads back as
truncated or invalid JSON, cut off mid-value, missing its closing braces, even though it
looked complete moments earlier in a different read.

This is a save-timing collision, not permanent data loss. Handle it as follows:
1. Re-read the file. It may already have resolved by the time you check again.
2. If it's still incomplete, reconstruct it from whatever partial content is visible in the
   truncated read, rather than overwriting from your own cached copy of what the file used
   to contain. If the user has been adjusting settings live in the app (physics sliders,
   colours, etc.), those changes may be reflected in the partial file and must be preserved,
   not clobbered.
3. Re-validate as JSON (or re-parse the YAML frontmatter, for node files) after any repair,
   before relying on it further.
4. Don't state a cause to the user with more confidence than the evidence supports. What you
   know is: the file was incomplete, here's what was recoverable, here's what was rewritten.
   Whether it was the app's save, your own write, or a filesystem sync delay is often not
   determinable from the file alone, say so rather than guessing.

**Attachments cannot be added programmatically.** The `attachments: []` field is not
something to populate by hand, and there is no tool call, API, or file-placement trick that
creates a real attachment. The user adds one in the app, in the node's Attachments section. Do not satisfy an
"attach a file" request by copying a file into `.filamental/assets/<node-id>/` and reporting
the node as having an attachment. That folder holds a page's cover and the pictures in its text, but a file placed there by hand
is not referenced by the node, and `attachments` will still read back as `[]`. If asked to
get a file "into" a node and there's a live MCP connection to the project (`mcp__filamental__*`
tools resolving successfully), that MCP has no attachment parameter either, check with
`get_node` before claiming success, don't assume a write worked. The correct approach: create
the file, leave it somewhere visible in the project folder (not inside `.filamental/`), point
to it by name in the node's notes, and tell the user to attach it in the app. There is
no scripted alternative. Note that a file left in the project folder becomes a distinct
file-backed node (type defaults to `unclassified`, properties carry `_asset_rel_path` and
`_asset_ext`, and the node has no markdown file of its own), not a markdown node with an
attachment, if the user wants a document to be independently clickable-to-open from the
graph rather than attached to an existing node, that file-node behaviour is probably what
they actually want; confirm which before building either one.

**Pictures and covers can be added, over MCP.** `add_picture` copies a picture on the user's
computer into `.filamental/assets/<node-id>/`. For the text of a page it returns the markdown
line to put in the note; with `as: "cover"` it sets `cover_image` and `cover_position_y`
(0 the top of the picture, 100 the bottom) in the front matter itself. Keep both fields when you
rewrite a node file by hand.

**How a page looks is not in its note.** Panels, columns, cards and table colours are in
`.filamental/layouts/<node-id>.json`, and the project's fonts and page colours are under
`doc_style` in `.filamental/world.json`. Use `read_page`, `format_page` and `set_project_style`
for these. Never write a layouts file by hand: each entry is matched to its block by a key worked
out from the text, and one that doesn't match does nothing. Never put styling, HTML or colour
codes in the note to get the same effect.
