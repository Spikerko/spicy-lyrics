<!-- spicy-legal ver=1 -->
# Privacy Policy

_Last updated: 29 November 2026_

**The short version:** to show you lyrics, Spicy Lyrics sends our server the song you're playing, your Spotify app's access token and your IP address. We use them to get your lyrics and to protect the service from abuse. We keep hashed (scrambled) copies for minutes or hours, and never longer than 7 days. Logs of failed or suspicious requests are kept for up to 30 days, and an account or connection we restrict for abuse stays on file while the restriction lasts. We don't sell your data, show ads or track you.

## Who we are

Spicy Lyrics is run from Slovakia (EU), and we are the controller of the personal data described here.

Contact us at [legal@spicylyrics.org](mailto:legal@spicylyrics.org) or on our [Discord server](https://discord.gg/lyrc). A person reads both.

This policy covers the Spicy Lyrics extension for Spotify and the online services it uses, including when another app sends requests to them. Our website, Discord bot and developer API have their own policies.

## What we collect and why

**When Spicy Lyrics starts, before you accept anything.** Your Spotify app downloads Spicy Lyrics, its settings, the tools it uses to romanize lyrics and these documents from our servers, jsDelivr and GitHub. These requests include your IP address and your Spotify and Spicy Lyrics versions. We need them to load the extension and show you these documents. Legal basis: our legitimate interest (GDPR Art. 6(1)(f)).

**When you view lyrics.** Our server receives:

- the song's Spotify ID and your Spicy Lyrics version
- your Spotify access token, the temporary key your Spotify app uses to talk to Spotify. Our server uses it to get the song's details from Spotify and to check that you're signed in to a real Spotify account. We don't store the token itself, only a temporary hashed copy of it.

We need these to find and send you the lyrics. Legal basis: providing the service you asked for (Art. 6(1)(b)).

**Animated covers.** When Spicy Lyrics shows an animated album cover, your Spotify app requests it from our artwork server. The request includes the album's barcode (UPC) and your IP address. Legal basis: providing the service you asked for (Art. 6(1)(b)).

**To keep the service running and safe.**

- Using your token, our server also reads your Spotify username from Spotify. We keep only a hashed copy, which we use to count users fairly and to spot accounts that misuse the service, unless we restrict your account (see "How long we keep it").
- We use your IP address and the hashed copies to limit how many requests one person can send, and to spot and stop abuse.
- Cloudflare Turnstile runs a short check that you're using a real Spotify app and not a bot. When it passes, a pass is saved in your Spotify app. The pass contains your IP address and basic details about your connection, such as its encryption version.
- We count active users and which songs people open lyrics for, so we know what to work on first, such as which album covers to animate. These counts are totals and don't say who you are.

Legal basis: our legitimate interest in keeping the service available, fair and free of abuse (Art. 6(1)(f)).

**Error and abuse logs.** When a request fails, is refused or is slow, the proxy in front of our server logs it: your IP address, your country, your app's user agent (which names your Spotify version), the time, and what was requested and how it went. When something looks like abuse, our server may also log your IP address and the song's ID. We use these logs to find and fix problems and to stop abuse. Legal basis: our legitimate interest (Art. 6(1)(f)).

Spicy Lyrics can't work without sending this data. If you don't want to send it, don't use Spicy Lyrics. We never ask for anything else: there's no account, and we don't ask for your name or email.

## How long we keep it

- Hashed token, username and IP address: up to 7 days, and usually much less.
- Turnstile pass: up to 7 days, both in your Spotify app and on our server.
- Song and user counts: kept as totals, which contain nothing about you.
- Logs: the proxy's logs are deleted after 30 days. Our server's own log is cleared whenever we update or redeploy the server. If we need specific entries to establish, exercise or defend legal claims, for example against abuse, we keep those entries until the matter is closed.
- If we restrict an account or connection for abuse, we keep its username or IP address for as long as the restriction lasts.

## On your device

Spicy Lyrics saves these inside your Spotify app:

- your settings
- a cache of lyrics
- the Turnstile pass
- a record of which version of these documents you approved

Lyrics files you add yourself also stay there. We can't see any of this, except the Turnstile pass, which your Spotify app sends with its requests to our servers.

A bug report you copy from Settings only goes where you paste it. It describes your setup, not your account.

## Services your Spotify app contacts directly

Some features make your Spotify app contact other services itself, so they see your IP address. Their own privacy policies apply:

- **Spotify**, for song details, covers and Canvas videos, using your own Spotify session. [Spotify's privacy policy](https://www.spotify.com/legal/privacy-policy/)
- **Apple (iTunes Search)**, which receives a song's title and artist when Spotify doesn't provide its release year. [Apple's privacy policy](https://www.apple.com/legal/privacy/)
- **Cloudflare Turnstile**, for the check described above. [Turnstile privacy addendum](https://www.cloudflare.com/turnstile-privacy-policy/)
- **GitHub** and **jsDelivr**, which host the extension's files and these documents. [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement) · [jsDelivr's privacy policy](https://www.jsdelivr.com/terms/privacy-policy)
- Our own file servers, for fonts, images and the tools that romanize lyrics.

Links you open, such as Discord, Ko-fi or GitHub, take you to those sites, and their own policies apply there.

## Who else receives your data

- **Cloudflare**, which every request to our servers passes through. [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/)
- **Our hosting providers.** Our servers are in the United States and in Slovakia.
- **Authorities**, but only when the law requires it.

We don't sell your data, show ads or use any third-party analytics or tracking service.

## Data sent outside the EU

Some of our servers and providers are in the United States. For those transfers we rely on the EU-US Data Privacy Framework where the provider is certified under it, and on the European Commission's Standard Contractual Clauses otherwise.

## Your rights

Under the GDPR you can ask us to:

- show you the data we hold about you and give you a copy
- correct it
- delete it
- limit how we use it
- send you the data you gave us in a format a computer can read

**Your right to object.** Wherever we rely on our legitimate interest, you can object at any time to how we use your data. We'll then stop, unless we have compelling legitimate grounds that outweigh your interests, or we need the data to establish, exercise or defend legal claims.

Email [legal@spicylyrics.org](mailto:legal@spicylyrics.org). It's free, and we'll reply within one month. Most of what we hold is hashed and deleted within days, so we often can't tell which data is yours. When that happens, we'll tell you.

You can stop at any time: once you uninstall Spicy Lyrics, it sends nothing more.

You can complain to a data protection authority. Ours is the Úrad na ochranu osobných údajov Slovenskej republiky, Hraničná 12, 820 07 Bratislava 27, Slovakia ([dataprotection.gov.sk](https://dataprotection.gov.sk)). You can also complain to the authority where you live.

## Automated checks

Our abuse checks run automatically. They can slow down or block a connection, account or app that seems to be misusing the service. They don't make decisions that have legal or similarly significant effects on you. If you think you were blocked by mistake, contact us and we'll review it.

## Children

You need to be at least 13, and old enough to use Spotify where you live.

## Security

Everything travels over HTTPS. We store your token only as a short-lived hash, never the token itself. We keep your username only as a hash unless your account is restricted, and we store as little as we can and delete it quickly. No system is perfectly secure, though.

## Changes

When we change this policy, Spicy Lyrics shows you the new version and asks you to confirm you've read it before you can keep using it.

## Contact

[legal@spicylyrics.org](mailto:legal@spicylyrics.org) · [Discord](https://discord.gg/lyrc)
