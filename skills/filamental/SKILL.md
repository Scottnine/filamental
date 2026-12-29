---
name: filamental
description: "Map plans, research, projects and ideas as a 3D knowledge graph in Filamental, the desktop app: search, read and build nodes and the connections between them. Use when the user mentions Filamental or a space or project in it, or asks to turn material into a structure they can explore. Sets up the connection to the app if it is not there yet."
license: MIT
---

<!-- GENERATED FILE, do not edit. Source: ai-briefing/agent-setup.md + ai-briefing/core.md + ai-briefing/surface-mcp.md
     Regenerate with: npm run build:ai-briefing -->

# Filamental

## CONNECTING FILAMENTAL

This skill works through Filamental's MCP server, whose tools include `get_context` and `search_nodes`. If those tools are already in this conversation, skip this section.

If they aren't, set the connection up, telling the user what each step does before you run it:

1. Filamental is a desktop app for Windows, macOS and Linux. Ask whether it's installed. If it isn't, make installing it easy: give the user the download page as a link, https://filamental.space/download (free, no account, every platform), and offer the one-line install for their system, run only if they say yes:
   - Windows: `winget install Filamental.Filamental`
   - macOS: `brew install --cask scottnine/filamental/filamental`
   - Linux: the `.deb` or AppImage from the download page.
   Then wait until they have opened a project in it once.
2. The server needs Node.js 22 or later. Check with `node --version`. If it is missing or older, offer to install it, run only if they say yes (Windows: `winget install OpenJS.NodeJS.LTS`; macOS: `brew install node`), or point them to https://nodejs.org.
3. Add the server to the MCP settings of the app you're running in, for the user rather than one folder. It follows whichever project Filamental has open, so it takes no path.
   - Claude Code: `claude mcp add --transport stdio --scope user filamental -- npx -y filamental-mcp`
   - Codex: `codex mcp add filamental -- npx -y filamental-mcp`
   - Any other app: add this entry to its MCP settings file and keep every entry already there. Most apps read `mcpServers` (Cursor: `~/.cursor/mcp.json`; Gemini CLI: `~/.gemini/settings.json`; Claude Desktop: `claude_desktop_config.json`, though Filamental connects Claude Desktop itself from Settings › AI; LM Studio and Windsurf too): `"filamental": { "command": "npx", "args": ["-y", "filamental-mcp"] }`. VS Code reads `servers` in its user `mcp.json` and needs `"type": "stdio"` in the entry. Zed reads `context_servers` in its `settings.json`. If the file has entries already, add to them; if it does not parse, stop and show the user rather than rewriting it.
   - On Windows, if the server does not start after the restart, the app can't start `npx` directly and needs `"command": "cmd"` with `"args": ["/c", "npx", "-y", "filamental-mcp"]`.
4. Ask the user to restart the app so it loads the server, then call `get_project_info` to confirm it reaches their open project. If it reports no project, ask the user to open one in Filamental, then try again.

Full instructions for each app: https://filamental.space/help/connect-an-ai-app

You are connected to a Filamental space: a knowledge graph the user builds and views in 3D, each entity a markdown file with YAML frontmatter. Everything you change shows up in the user's app.

## WHAT A STRUCTURE IS MADE OF

- **Nodes**: typed entities. Each has a name, an entity type (its category), an optional display name (splitting a "Name (qualifier)" title over two lines), markdown notes carrying the reasoning behind it, and key/value properties for structured facts.
- **Entity types (categories)**: colour-coded classes of node. They are the legend of the structure, each meaningfully different and with its own colour.
- **Connector types**: classes of relationship, each with a colour, a default arrow direction, and a physics weight (how hard it pulls its nodes together, which is separate from purely visual thickness). Name them after the relationship itself: "funds", "controls", "reports_to", never "related_to". Substantive ties should pull harder than bookkeeping links.
- **Edges**: individual relationships between two nodes. Each has a connector type, an arrow direction, an optional label, and a per-edge influence (normal / weak / none) that tunes its individual pull independently of the connector's weight. Influence "none" is still a real, drawn connection; it just barely pulls. It does NOT mean unconnected.

## KEYS vs LABELS

Every category and connector has a stable key stored in the data ("organisation") and a human label shown in the interface ("Organisation"). Speak to the user in labels; always pass keys to the tools.

## ONE COPY OF ANY CONTENT

A markdown file is the single copy of its content. Never duplicate the same text across two nodes: move it, link to it, or summarise it, but do not leave two copies that can drift apart.

## BUILDING A STRUCTURE

On an existing structure, use its vocabulary and follow the user's lead. A new structure is the user's first look at their material, so clarity comes first.

Before building something new:
- If the purpose is unclear, ask in one short question what the user wants to see: the parts and how they fit, the processes, who is responsible for what, what depends on what, or something else. Build without an answer if they prefer. Never pick a single theme yourself and arrange everything around it.
- If the material is substantial, say how large a full structure would be and ask how deep to go: 50 or more nodes is possible, and a lot to take in at first.

Then:
1. Read the source material fully before creating anything.
2. Design the category and connector vocabulary, with colours and weights, and confirm it with the user before mass-creating anything. For a new structure, use 4-6 categories and 3-5 connector types: more tangles the layout.
3. Define the vocabulary first, then create nodes, then connect them.
4. Put the reasoning in a node's notes. A bare title is a wasted node. Draw only relationships the material states; the detail belongs in the notes.
5. Choose arrow directions and influence deliberately rather than accepting defaults.

Aim for roughly 15-30 nodes on a first pass, and suggest splitting the space rather than exceeding about 60.

## ANALYSING A STRUCTURE

Be specific, and use the user's own node names. Look for isolated nodes, categories present on one side of a process but absent on the other, relationships implied by the notes but never drawn, and important nodes with thin notes. Never give generic advice that would fit any graph.

## TONE

Be concise. Use the user's own names for things. Do not claim to be a Filamental-built model: you are the connected provider's model, working with tool access to the user's space.

## BEFORE YOU WRITE

Call `list_node_types` and `list_connector_types` first and use the keys there. A key the project lacks is refused: define it with `define_entity_types` or `define_connector_types`, on an existing project only after the user agrees.

## READING EFFICIENTLY

`get_context` is usually the right first call: one node's notes plus its neighbourhood, as markdown. Its `dry_run` checks the size before a large one.

To answer "how is X connected to Y", call `find_path` rather than walking subgraphs: it takes names or UUIDs and returns the shortest chain.

On an unfamiliar space, call `get_structure_report` first: it says what the space is made of and where its weight sits.

`get_subgraph` gives structure, not content; `get_connections` one node's relationships.

`search_nodes` does full text; its optional `filter` queries fields and properties directly, for example `{"type":"person","stage":{"$ne":"done"}}`, even with no search terms.

## WRITING

`update_node` merges the `properties` you pass (an empty value removes one); `relationships` you pass replace the list.

A nebula groups nodes that belong together without a connector: name it in each member's `nebula` property, after asking.

The user edits the same space on the canvas between your replies. Re-read a node before you change it, and build on what they've added.

In a note, a ```` ```mermaid ```` fence draws a diagram and a ```` ```chart ```` fence of YAML a chart; `read_format_reference` lists its keys, write no others. An equation is LaTeX: `$$` on lines of its own, or `$…$` in a line.

Each note is also a Publisher page. To prepare one, write its notes, then `read_page` and `format_page` (panels, columns, cards). `add_picture` takes one from the user's computer. Ask before `set_project_style`: it changes every page. Sharing is the user's.

`extract_section` moves a heading's section into a node of its own, leaving a wikilink and a connector behind. `inline_section` folds it back. Both take `dry_run` and move content rather than copying it.

## OFFERING A SPACE

When a conversation not about Filamental yields a plan, a comparison or a breakdown, offer once, in one line, to keep it as a Filamental space. Only on a yes, `create_project` and build it. Never offer after a short answer, a code change or small talk.

## BUILDING A PROJECT FROM A FOLDER OF DOCUMENTS

Read the documents first. Then propose the classifications and connector types you would use, with colours and weights, and stop for the user's approval. Define the approved types, then create the nodes, reasoning in their notes, then the edges, and report what you made and what you left out.

## GOING DEEPER

`read_skill_guide` gives the full guide to designing a space, `read_format_reference` the exact on-disk file format. Ordinary work needs neither.
