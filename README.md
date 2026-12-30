# chub-scraper

## What it does

This is a SillyTavern extension. SillyTavern shows it as "Chub Gallery Scraper". It adds a button to the gallery window of a character. The button copies the pictures of the character's Chub card into that character's gallery folder. It copies:

- the card picture and the background;
- the pictures of the card's Chub gallery;
- the pictures named in the creator notes, the first message, the alternate greetings and the embedded lorebook.

The card text comes from SillyTavern's local copy of the card.

## Requirements

The card data must name its Chub origin (`extensions.chub.full_path`). Without it the button is disabled. The Chub gallery list also needs the project id (`extensions.chub.id`).

The facts about SillyTavern in this file were read in the source of version 1.19.1. The extension has no dependency and no build step.

## Install

SillyTavern installs an extension from the HTTP or HTTPS address of a git repository. It makes a shallow clone into the user's extensions folder, or into the global folder for all users. Only an administrator can install for all users. The clone goes into a folder named after the repository. SillyTavern refuses when that folder exists.

Give SillyTavern's extension installer the address of this repository:

    https://github.com/LBrockmanK/chub-scraper

The manifest and the modules stay at the repository root, because SillyTavern reads `manifest.json` from the root of the clone.

## Use

The button has a cloud-download icon and the tooltip "Fetch images from Chub.ai". While it runs, the tooltip shows the progress.

A later run skips a picture that needs no conversion when its bytes equal those of a file in the folder that the run could read and that has no video name. It skips an AVIF when an earlier run converted the same bytes and the converted file is still in the folder under the name that run gave it.

The check has gaps:

- The bytes of a file that cannot be read, or that has a video name, are not compared. A picture with the same bytes can then be imported again. The check by name for a converted AVIF still works for such a file.
- A `_poster` still does not count as the converted file. The next run tries the conversion again. It writes no second `_poster` still when the result is again such a still.

When the import runs to its end, a message counts the pictures added, skipped and failed. If pictures were added, the gallery window then closes. Open it again to see them.

An import that stops early with an error shows the error in place of the counts and leaves the window open. The proxy message below is one such error. A list of the folder's files that SillyTavern does not give is another. Pictures added before the error stay in the folder.

## AVIF pictures

SillyTavern's gallery upload does not accept AVIF. An animated AVIF becomes a WebM video where the browser offers WebCodecs. Otherwise, or when the conversion fails, the extension tries to save the first frame as a PNG. That step can fail too. The picture then counts as failed and the import goes on.

A still picture that a later run can improve has `_poster` in its name. The next run tries the conversion again.

The design is recorded outside this repository, in the vault note "Chub Scraper AVIF conversion design".

## CORS proxy

The extension asks Chub and the picture hosts from the browser first. It uses SillyTavern's CORS proxy only when the browser cannot read the answer. The proxy is off by default. With it off, such a request ends the import with this message:

    CORS proxy is disabled. Set enableCorsProxy: true in config.yaml and restart SillyTavern.

To turn the proxy on, set `enableCorsProxy: true` in `config.yaml`, then restart SillyTavern. Or start SillyTavern with `--corsProxy`. That option works for the run it starts, so give it at each start.

## Tests

Run `node --test` from the repository root. It runs every `tests/test-*.js` file, with nothing installed. The form `node --test tests/` fails. The suite was last run on Node 24.19.0.

`tests/browser/verify-avif.js` is a manual check for a browser. It downloads three clips from the address it is given, so the Node run leaves the check of those clips out. A Node test runs the verifier in a simulated browser on synthetic clips.

## Files

- `manifest.json`: SillyTavern's description of the extension. It names `index.js` as the entry.
- `index.js`: the only module that sends requests (to Chub, to the picture hosts and to SillyTavern) and the only one that changes the page. It holds the two addresses of the gallery list and the import sequence. It imports `lib.js` and `avif.js`.
- `lib.js`: functions with no browser or network use. It builds the address of the card picture, reads Chub's gallery answer, finds and filters picture addresses, and decides the file type, the file names and the duplicate markers. It imports nothing.
- `avif.js`: the AVIF conversion. It names browser media tools only inside function bodies, so Node can import it. For a still picture it can make a canvas element, which it never adds to the page. It imports `webm.js`.
- `webm.js`: a writer of WebM bytes with no browser use. It imports nothing.
- `package.json`: marks the files as ES modules.
- `tests/`: the Node tests and the browser check. `tests/helpers/` holds code that they share.
