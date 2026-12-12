# App Store pack

## Set up

Gives the agent `appstore_reviews`: any app's App Store reviews by its link or id, newest first, with rating counts, the app version and the storefront. It reads Apple's public review feed, so there is no key and no Apple account involved, and it never replies to a review. Reviews are kept per country storefront; the tool picks storefronts itself, starting with every one and learning where an app's reviews come from (`.state/cache/appstore/<id>.json`). Apple's feed keeps about the 500 most recent reviews per storefront and now and then comes back blank: the tool says what it read, and a read where nothing came back gives no count rather than zero.

**(1) Grant** via §E: `mcp__plugin_agentlayer_agent__appstore_reviews`.

**(2) Summary:**

```
✅ App Store pack activated.

Tool permission:   appstore_reviews
Keys:              none

Check with: "show the latest App Store reviews for <app link>".
To watch an app's reviews in a helpdesk pulse, add `appstore: <id>` to its queue profile (/agentlayer:helpdesk setup <slug>).
```

## Remove

- Revoke `appstore_reviews` from `permissions.allow` (§E remove helper). There are no keys. `.state/cache/appstore/` holds only what the tool learned about storefronts; leave it unless the operator asks.
