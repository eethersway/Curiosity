# Curiosity — Chrome Web Store submission guide (V1)

Everything below is in `store-assets/` unless noted. Total hands-on time: ~45 minutes, then review wait.

## 0. What you're shipping

`curiosity-0.4.0.zip` — the packaged extension (manifest, scripts, popup, options, icons). BYOK + Obsidian-required, positioned as "Curiosity for Obsidian users."

## 1. Host the privacy policy (10 min) — do this FIRST

Chrome requires a public privacy policy URL before you can submit.

1. Create a GitHub account if needed, then a new public repo named e.g. `curiosity-privacy`.
2. Upload `privacy-policy.html` and rename it `index.html` (Add file → Upload files).
3. Repo Settings → Pages → Source: "Deploy from a branch" → Branch: `main`, folder `/ (root)` → Save.
4. After ~2 minutes your policy is live at `https://<your-username>.github.io/curiosity-privacy/`.
5. Keep that URL handy — it goes in the store listing's Privacy tab.

## 2. Register as a developer (5 min)

1. Go to https://chrome.google.com/webstore/devconsole with the Google account you want to publish under.
2. Accept the developer agreement and pay the one-time **$5** registration fee.
3. In Account settings, verify your contact email — required before publishing.

## 3. Create the item (15 min)

1. Developer Dashboard → **+ New item** → upload `curiosity-0.4.0.zip`.
2. **Store listing tab** — copy everything from `store-listing.md`:
   - Name, short description, detailed description, category.
   - Upload the 4 screenshots and (optionally) `promo-tile-440x280.png`.
   - Store icon: upload `icon512.png` (it scales down cleanly).
3. **Privacy tab**:
   - Single purpose statement → from `store-listing.md`.
   - Permission justifications → from `store-listing.md` (one box per permission).
   - Data usage → check **Website content** and **Authentication information** only, with the explanations from `store-listing.md`; certify the three disclosures at the bottom.
   - Privacy policy URL → your GitHub Pages URL from step 1.
4. **Distribution tab** → Visibility: **Unlisted** (recommended for V1 — anyone with the link can install, but it's not searchable; flip to Public later without re-review of the listing).

## 4. Submit and wait

- Click **Submit for review**. Because of `<all_urls>` host permissions, expect the slower review lane: typically a few days, occasionally 2–3 weeks.
- You'll get an email on approval or rejection. Rejections state the policy section; fix and resubmit (the appeal process is also fast now if you believe it's wrong).
- Don't change the zip while a review is pending — it restarts the clock.

## 5. Common rejection traps (already handled, for awareness)

- ✅ Privacy policy URL present and specific (not a generic template).
- ✅ Permissions all justified; no unused permissions in the manifest.
- ✅ No remote code (we load nothing external).
- ✅ Single purpose is crisp and the listing doesn't promise unrelated features.
- ✅ Screenshots show the actual product.
- ⚠️ One judgment call: reviewers sometimes push back on `<all_urls>`. If they do, reply with the justification text — highlight-anywhere is the product's single purpose, and image fetching requires cross-origin access. This usually resolves on appeal.

## 6. After approval

- Share the unlisted link with beta users (r/ObsidianMD, Obsidian Discord's #share-showcase, Obsidian forum are the natural first audiences).
- When you're ready: Distribution tab → Public.
- Each future update: bump `"version"` in manifest.json, rebuild the zip, upload — updates are usually reviewed faster than first submission.

## Rebuilding the zip after code changes

From the extension folder, zip ONLY the production files:

```bash
cd highlight-scholar
zip -r ../curiosity-<version>.zip manifest.json background.js content.js \
    popup.html popup.js options.html options.js icons/
```

(Or ask Claude to rebuild and re-verify it.)
