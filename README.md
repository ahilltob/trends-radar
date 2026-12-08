# Trends Radar

Browse Google and X trends in Canada and the U.S., compare them with published headlines, and replay a topic across both sources on one map.

## Tuesday demo

Open **offline/Trends-Radar.html** in a current browser. It opens in **Live** with **Sample data** selected. The file includes the map, fictional feed snapshots, story images, and sample post excerpts. It works without an internet connection, account, or installation.

1. Click **Canada** on the map. Compare the latest national Google searches with the national X trends. Each list has its own snapshot time.
2. From the opening map, you can also scroll in over southern Canada until provinces and states become clickable. Select **Ontario** for its Google list, then zoom closer and click **Toronto** or **Ottawa** for the city's X list. Click an X topic for example posts. Scroll out to return to broader map levels. The **+** and **−** controls also change levels.
3. Choose the **Replay** button beside **Northern lights** or **#NorthernLights**. Select **Overlay** and scrub to **1:00 p.m. ET**. Ontario’s Google feed and Toronto’s X feed both list the topic at **#10**, so their symbols share a colour. At **2:00 p.m.** Toronto turns red at **#1**. At **3:00 p.m.** the topic drops out of Toronto’s list.
4. Switch between **Google**, **X Trends**, and **Overlay**. All three keep the same story and time. Select a symbol or open **View all** to read its **first seen in this feed** timestamp.
5. Open **Headlines** and compare **Moon mission countdown begins on the Florida coast** on December 1. The fictional publication time is **8:05 a.m. ET**. Choose **Open replay** and press **Play**. Florida's Google feed first lists the topic at **8:30**, followed by Miami's X feed at **9:00**.

Google regions fill their province, territory, state, or district. Circles mark Google U.S. metros and diamonds mark X cities. A national feed colours the country and highlights its perimeter. Google and X have distinct national outlines in Overlay. Selecting a place shows its feed position and observation time.

## Ask Trends Radar

Open **Ask Trends Radar** and type a question, or click **Why?** beside a topic in Live. Try “What's trending in Canada?” or “Where did this topic appear first?” You can ask follow-ups and open the numbered sources to inspect a headline or see a feed on the map.

On a live X trend, **Why?** checks up to five X News stories, searches the web and Bing News for publisher links, and uses up to four publisher pages. It can read individual updates in a live blog as of the selected time. It checks what happened by then and can look for a dispatch when the first results are previews. The story can take place anywhere. Region-tagged posts can help narrow the search. The explanation cites reporting and relevant X News stories. Click the trend title to see individual posts. On a Google trend, follow-ups can use publisher passages and a verified web explanation can be reused for 30 minutes for the same ongoing trend in the same feed.

For the offline walkthrough, open the moon-mission replay in **Overlay**. Pause at **8:45 a.m. ET** and ask “Where has it shown up?” Florida Google appears. At **9:05 a.m. ET**, ask again. Miami X appears too. All answers in the offline walkthrough use the fictional sample.

On the hosted site, **Collected feeds** can answer simple lookups directly from saved records. To enable open-ended questions and web research, apply the project's Ask budget migration to Supabase. In the Vercel project's **Settings → Environment Variables**, set the following for Production and redeploy.

| Variable | Value |
| --- | --- |
| `OPENAI_API_KEY` | An OpenAI API key with billing enabled. Mark the key sensitive. |
| `AI_MONTHLY_BUDGET_USD` | Your monthly US-dollar allowance for Ask, entered as a number. |
| `ASK_AI_ENABLED` | `true` to enable the hosted AI. |

Each AI question temporarily reserves $0.65 from the monthly allowance. On completion, the server calculates the cost from OpenAI's reported token usage and billable searches and releases the rest. A question costing $0.02 returns $0.63 to the available balance. If a provider response is lost or usage is incomplete, the reservation stays pending for reconciliation. The meter uses UTC calendar months. If the remaining allowance cannot cover a new reservation, the app answers from saved records and explains why research was skipped. X has its own budget.

In **Live**, GPT-6 Luna can look up saved records, then search and read web pages to investigate an explanation. **Replay** uses the map's selected time and saved evidence. The answer distinguishes when a feed first listed something from a possible reason for the attention.

## Canadian city search interest

Open **Canada → Ontario → Toronto** in Live. In **City search interest**, pick a term from Ontario’s Google list or Toronto’s X list, or type your own. **Open Google Explore** opens a separate tab with that province, term, and a seven-day window. Choose **City** in the geographic breakdown and look for Toronto. The link needs internet access only when you open it.

Explore reports relative search interest. Small search volumes may yield no city result. The replay clock uses timestamps from the Google and X feed snapshots. To bring an actual city comparison to an offline presentation, use the download button on Google’s geographic breakdown and keep the CSV with its term, province, and date range.

[Google’s guide to geographic comparisons](https://newsinitiative.withgoogle.com/en-gb/resources/trainings/google-trends/basics-of-google-trends/) · [Export a Google Trends chart](https://support.google.com/trends/answer/4365538)

## Run locally

Use **Node.js 22.14 or newer**. Extract the project, open a terminal in its **Trends-Radar** folder, and run:

```sh
node server/main.mjs
```

Open **http://127.0.0.1:3000**. No dependency installation is required. The local app uses sample snapshots until collection is enabled or saved snapshots are available. The data selector lets you switch between **Sample data** and **Collected feeds** in either workspace.

From the opening map, Canada and the U.S. stay selectable for the first three typical mouse-wheel steps. The fourth reveals province and state click targets. Trackpads transition at the same magnification. Clicking a country sooner opens its national lists immediately.

## Host the map on Vercel

For a personal demo, Vercel Hobby serves the map and Supabase Free collects and saves its history. Supabase checks each Google feed every 15 minutes, even when the map is closed.

1. Follow the [Supabase setup](supabase/README.md) to start Google collection. Google needs no API key.
2. In a private local terminal, run the command below. It prints a new read token and its hash on separate lines.

   ```sh
   node -e "const c=require('node:crypto'), t=c.randomBytes(32).toString('base64url'); console.log(t); console.log(c.createHash('sha256').update(t).digest('hex'))"
   ```

3. Paste **only the hash** in place of `HASH` and run this in your project's Supabase SQL Editor.

   ```sql
   insert into radar_internal.reader_keys (token_hash) values (decode('HASH', 'hex'));
   ```

4. Import this GitHub repository into Vercel and use the repository root. In the project's **Environment Variables**, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` from Supabase's **Connect** dialog. Set `RADAR_READ_TOKEN` to the first output line and mark it as sensitive. Apply all three to Production and deploy.
5. Open the Vercel URL and choose **Collected feeds**. In **Feed status**, confirm a successful Google poll, then open Canada. **Sample data** gives you the fictional walkthrough at any time.

Paid X collection starts disabled. To add hourly trends and click-to-load example posts, follow the [X setup](supabase/README.md#enable-x-when-ready).

## Connect the feeds

**To collect while your laptop is off**, use the [Supabase setup](supabase/README.md). Supabase runs the timer and saves the snapshots in a private database. Start Google first. Add X after configuring its server-side bearer token and enabling paid collection. The map can read that history when you next open the Node app with `SUPABASE_URL` and `SUPABASE_SECRET_KEY` configured.

**To collect on this computer**, keep the Node app running with the source settings below. Closing it pauses collection until the next start.

Copy **.env.example** to **.env** beside **package.json**. On Windows, use `Copy-Item .env.example .env`. On macOS or Linux, use `cp .env.example .env`.

| Source | Settings in .env | Collection |
| --- | --- | --- |
| News | `NEWS_LIVE_ENABLED=true` | Public headline feeds every 15 minutes. Restart the local server after changing the setting, then choose **Collected feeds**. |
| Google | `GOOGLE_LIVE_ENABLED=true` | Public Trending Now RSS every 15 minutes for Canada, the U.S., Canadian provinces and territories, U.S. states and D.C., and the 13 U.S. metro markets listed below. |
| X | `X_PAID_COLLECTION_ENABLED=true` and `X_BEARER_TOKEN=your_token` | Hourly country and supported city lists. Set both values when you want to authorize paid reads. |

The U.S. local feeds cover **Seattle, San Francisco, Los Angeles, Denver, Dallas–Fort Worth, Minneapolis, Chicago, Detroit, Atlanta, Miami, Washington, D.C., Boston, and New York City**. Google uses the corresponding metro markets, and X uses its verified city feeds. Canada retains its provincial and territorial Google coverage and its supported X cities.

Restart the server after changing these settings. **Feed status** reports collection progress, upstream errors, and skips. The X token stays on the server. The collector checks X's current location directory, then its legacy directory if the current endpoint is unavailable. If both are unavailable, it checks the requested countries and cities at their historically documented WOEIDs. Only successful, geographically consistent responses enter the map, and the same response supplies the trend list. Halifax always requires a dedicated Canadian city entry in a live directory.

The server saves successful and failed polls in daily journals under **.radar-data/**. Leave it running to build local history. Live shows the latest successful list, its collection time, and any later collection failure. A successful empty list is recorded separately from a failed poll. The browser refreshes collected data from the local server every 30 seconds.

Opening Live, selecting a place, and replaying a story use saved snapshots. With paid X reads enabled, **Why?** can look up matching X News stories and fetch up to ten posts tagged in the selected region. Clicking the trend title opens the same regional post sample. A geotag identifies the place attached to a post. People can discuss a trend without tagging their location, so a regional search can be empty. On province and state pages, the X list shows its national ranking while the post search uses the selected province or state. Replay uses regional examples already saved by the selected time.

For a province or state, the app checks the place on up to ten country-tagged search results and keeps the ones it can locate in that subdivision. The national list and its subdivision views share that saved search for the same trend run. An empty sample means none of the checked results had a matching place.

### Alternative Node hosting

Use one always-on Node.js process with outbound internet access. Start it with `npm start`, bind it with `HOST=0.0.0.0`, and use the port supplied by your host. Mount a persistent disk and point `RADAR_DATA_DIR` at its mount path so replay history survives redeploys. The standalone HTML is the offline sample.

For a Google-only launch, enable `GOOGLE_LIVE_ENABLED` and leave paid X collection off. Open **Collected feeds → Feed status** to check the first successful poll for the places you plan to show. Start collecting before the demo to build a replay. To add X, configure its bearer token in the host's secret settings, set a spending limit in the X Developer Console, then enable the paid collector.

### Optional public Google archive

For a public archive of Google's RSS snapshots, set the GitHub Actions repository variable `RADAR_PUBLISH_GOOGLE` to `true` and run **Collect Google trends** once from Actions. The workflow then checks the feeds on a 15-minute schedule and commits observations under `google/` on the separate `radar-data` branch. With the variable unset, a manual run checks the two national feeds plus Ontario, Michigan and the Detroit metro. It reports feed status and counts only. Leave the variable off when Supabase is handling collection. To replay a public archive locally, point `RADAR_DATA_DIR` at the `google` directory of a checkout of that branch and start the Node app with polling off.

## Reading the replay

Heat follows the topic’s position in the most recent successful list at or before the replay clock. Red means first in the feed, and lower positions move toward blue. Every source uses the same rank scale. A successful poll that omits the topic clears the heat for that place. A failed poll retains the last known position and its observation time.

Replay opens on the topic’s earliest saved sighting and shows up to 15 minutes before it on the timeline. Each bar counts the distinct visible feeds that listed the topic in a successful check during that interval. A feed can appear in later bars for as long as its checks keep listing the topic, or when it returns. Select a bar to jump to its first recorded listing. **First seen in this feed** shows the earliest sighting for each place. All times are Eastern.

Google and X share a replay for topic names that differ only in case, spacing or hashtag formatting. **Related Google searches** shows nearby Google sightings with longer labels that include the X topic. Select a search to see its recorded Google rank in the named feed at the time shown.

## Comparing news and trends

**Headlines** shows Canadian and American outlets separately for the selected Eastern calendar date. When an outlet has no headlines that day, its section can show its latest available headline with the publication date and a way to open that day. The daily totals only count articles from the selected day. Each publisher title links to its original article.

On the hosted app, **Compare** looks for related wording in the headline and the publisher’s short summary. It searches saved Google and X topics from the 24 hours before and after publication. A new trend also searches headlines that were already published. The model reviews the closest candidates and exact phrase matches. **Why this matched** shows the words that support each confirmed link. A story can match several topics or have no confirmed match.

In **Open replay**, the selected headline has its own publication marker on the shared Google and X timeline. The marker stays visible when switching sources or advancing into another day. If publication falls outside the saved trend history, the timeline extends to include it and identifies the gap in coverage. A headline without a publication timestamp has no publication marker.

Recent comparison windows may still be collecting, and an overlap can occur in either order. These counts cannot establish that an outlet caused people to search or post.

The news collector checks Canadian and U.S. outlets every 15 minutes and saves titles, available bylines, article links and timestamps. Each country section reflects where the newsroom is based. A headline can cover an event anywhere.

| Country | Outlets and coverage |
| --- | --- |
| Canada | [CBC News](https://www.cbc.ca/news/canada), [CTV News](https://www.ctvnews.ca/canada/), and [Global News](https://globalnews.ca/canada/) for national coverage. [ICI Radio-Canada](https://ici.radio-canada.ca/info) and [La Presse](https://www.lapresse.ca/actualites/) for French-language reporting. [The Conversation Canada](https://theconversation.com/ca/republishing-guidelines), [rabble.ca](https://rabble.ca/standard-terms-for-contributions/), and [The Energy Mix](https://www.theenergymix.com/about-the-energy-mix/) for analysis, politics, labour, climate, and energy. |
| U.S. | [ABC News](https://abcnews.com/Technology/RSS/story?id=32076) for national headlines, [Stateline](https://stateline.org/republishing-guidelines/) for state policy nationwide, [TechCrunch](https://techcrunch.com/rss-terms-of-use/) for technology, and [Michigan Advance](https://michiganadvance.com/republishing-guidelines/) for Michigan reporting from its newsroom and credited partners. |

Publication time comes from the publisher. First collection time records when Trends Radar saw the article. Articles without a publisher time are listed by their collection date and excluded from timed comparisons. ABC headlines are available for seven days.

For CTV, Replay uses the article’s labelled **Published** time. The collector reuses verified timestamps on later polls. For Radio-Canada it reads the original publication time from the newsroom’s news sitemap. Both publishers’ RSS feeds can show the time of a later edit.

The offline file includes fictional desks and prepared matching examples. Try **Headlines → Pacific Demo Desk → Green ribbons fill the sky above British Columbia**. The summary mentions *aurora borealis*, and the confirmed topic is *Northern lights*. A local news archive in `.radar-data/headlines.sqlite` uses a labelled wording comparison. [Hosted matching and collection setup](supabase/README.md)

Run `node --test` for offline regression checks and `node scripts/build-offline.mjs` to rebuild the standalone demo. Geography sources are in **public/geo/SOURCES.txt** and artwork credits in **public/images/CREDITS.txt**.

[Google Trending Now](https://support.google.com/trends/answer/3076011) · [Detroit metro RSS](https://trends.google.com/trending/rss?geo=505) · [X Trends by WOEID](https://docs.x.com/x-api/trends/get-trends-by-woeid) · [X location directory](https://docs.x.com/x-api/trends/trend-locations/introduction) · [X recent search](https://docs.x.com/x-api/posts/search-recent-posts)
