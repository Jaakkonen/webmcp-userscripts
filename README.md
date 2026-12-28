# WebMCP userscripts

Userscripts that give websites [WebMCP](https://webmachinelearning.github.io/webmcp/)
tools they do not have yet, so an AI agent can use a site through your own
signed-in browser tab. All tools are read-only.

| Script | Tools |
| --- | --- |
| [Sisu](scripts/sisu.user.js) (Aalto University) | `sisu_get_enrolments`, `sisu_get_attainments`, `sisu_get_study_rights`, `sisu_get_study_plans`, `sisu_get_schedule` |
| [K-Ruoka](scripts/k-ruoka.user.js) | `kruoka_search_stores`, `kruoka_search_products` |
| [Tori.fi](scripts/tori.user.js) | `tori_search_listings`, `tori_get_listing` |
| [Verkkokauppa.com](scripts/verkkokauppa.user.js) | `verkkokauppa_search_products`, `verkkokauppa_get_product`, `verkkokauppa_get_outlet_item` |
| [Power.fi](scripts/power.user.js) | `power_search_stores`, `power_search_products`, `power_get_product`, `power_get_outlet_item` |
| [Gigantti.fi](scripts/gigantti.user.js) | `gigantti_search_stores`, `gigantti_search_products`, `gigantti_list_outlet_conditions`, `gigantti_get_product` |

## Use

You need:

- a Chromium browser with native WebMCP. Where it is off by default, start the
  browser with `--enable-features=WebMCP`;
- a userscript manager such as Tampermonkey, with "Allow User Scripts" turned
  on in its extension details;
- something that calls WebMCP tools: an agent in the browser, or a bridge to
  local MCP clients such as
  [webmcp-bridge-ext](https://github.com/themakers/webmcp-bridge-ext).

Open a script's raw file to install it, then keep a tab of the site open and
signed in. The tools exist only while that tab is loaded; pin it if your
browser unloads background tabs.

## Privacy

Requests go only to the site itself, with the tab's own session. Cookies and
tokens never leave the page. The Sisu tools pick the fields they return, and
leave out names, student numbers and person ids. What a tool does return goes
to the agent, and so to its model provider.

## Writing a script

One self-contained file per site in `scripts/`, with no build step and
`@grant none`. Register tools only through `document.modelContext`, so any
WebMCP client can use them, and return `{ error }` for problems the user can
fix: browsers hide the message of a thrown error. Test with `bun test`.

The sites' APIs are undocumented and may change without notice. This project
is not affiliated with the sites.
