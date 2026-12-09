# Sourcing gap for the 10 published sets

Snapshot of the latest `complete` row in `admin_set_release_jobs` for each set, read on 2026-12-09. No code changes. No secrets.

## Definitions

- **Checklist** is `baseCount` in `server/services/baseballExpansion/registry.ts`. Each of these ten is the published base-set size, not the supplier's highest card number.
- **CardHedge cards** is that job's `total_count`: rows the prepare search returned with `raw_images_only: true` (`server/services/setRelease/runtime.ts`).
- **Images** is `total_count` minus card rows held with reason `source_unavailable`.
- **Pass** is the job's `pass_count`.
- **Not returned** is checklist minus CardHedge cards, and only when that difference is positive. The search also returns inserts and variants, so a job larger than the checklist does not prove every base card came back. The shortfall is a lower bound on missing base cards. It is not a matched card-number diff.

A second image source does not move cards that already had an image and were held for detection (`name_not_detected` 1,069, `mask_refused` 325, plus smaller image-quality holds). Those 1,497 holds are a masking gap.

## Counts

| Set | Checklist | CardHedge cards | Images | Pass | No image | Not returned | Job | Finished (UTC) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 1988 Donruss | 660 | 437 | 325 | 275 | 112 | 223 | `4f7c393d-1257-49d9-b7d1-f4287892409c` | 2026-12-08 21:22 |
| 1991 Topps | 792 | 1,610 | 1,199 | 700 | 411 | 0 | `195bf753-d8cf-4874-afa2-8f5d56614a02` | 2026-12-08 23:12 |
| 1988 Fleer | 660 | 209 | 168 | 104 | 41 | 451 | `416d752c-0126-46f2-b0d7-b8bd1de75a6b` | 2026-12-09 00:03 |
| 1990 Fleer | 660 | 688 | 488 | 244 | 200 | 0 | `4599fba1-36d3-4272-a686-b09197f3998c` | 2026-12-09 00:35 |
| 1991 Fleer | 720 | 80 | 64 | 36 | 16 | 640 | `3c621f1d-29c9-4e9c-a272-74f2fba72066` | 2026-12-09 01:36 |
| 1986 Donruss | 660 | 146 | 143 | 51 | 3 | 514 | `7d56e553-3762-4832-9295-775de4b3e249` | 2026-12-09 02:24 |
| 1990 Donruss | 716 | 743 | 573 | 471 | 170 | 0 | `9d8f8e2d-5f8e-4e5a-86be-f24e59de78d7` | 2026-12-09 04:55 |
| 1991 Donruss | 770 | 815 | 470 | 206 | 345 | 0 | `8ac27d78-5af1-4bba-b30f-c08168c621b1` | 2026-12-09 03:51 |
| 1989 Upper Deck | 800 | 147 | 132 | 94 | 15 | 653 | `10345405-fdfc-490f-9f08-a9b004f78877` | 2026-12-09 05:46 |
| 1990 Upper Deck | 800 | 825 | 499 | 383 | 326 | 0 | `4ac94b1a-ff89-4987-b5ee-ee04f3ec5d5e` | 2026-12-09 06:38 |
| **Total** | **7,238** | **5,700** | **4,061** | **2,564** | **1,639** | **2,481** | | |

Pass rate on cards that had an image: 2,564 / 4,061 (63%). The five short sets are 1988 Donruss, 1988 Fleer, 1991 Fleer, 1986 Donruss, and 1989 Upper Deck.

## Second sources

Prices below are not invented. Where a vendor does not publish a bulk rate, the cost is "their quote."

### 1. CardHedge, same key, `raw_images_only: false`

Prepare currently searches with `raw_images_only: true`. The same API accepts `false` and returns the non-raw image when CardHedge has one. This is the existing contract, not a new vendor.

It can only help the 1,639 rows already returned with no raw image. It does nothing for the 2,481 checklist slots the search never returned. This report did not re-query CardHedge, so how many of the 1,639 have a non-raw URL is unknown. Ceiling, if every one of them had a usable front and passed at the current 63% image rate: about 1,034 more passes. That rate is the rate on the images we already have.

Cost: more calls on the current key. No new account. The per-call price is not in this repo.

### 2. A written license of complete-set scans

Buy or license front scans from the person or company that owns the files, for the 2,481 checklist cards the raw search did not return: 1988 Donruss 223, 1988 Fleer 451, 1991 Fleer 640, 1986 Donruss 514, 1989 Upper Deck 653. The rights holder can be the photographer, or the brand (Topps / Fanatics, Upper Deck) for sets they still control. The files have to be licensed for use inside the game. Downloading them from a gallery is not that license.

This is the only option aimed at cards CardHedge never returned. Ceiling, if every file is a usable front and the current image pass rate holds: about 1,566 more passes. Cards that fail the name mask stay held.

Cost: a negotiated one-time or term license. There is no public list price.

### 3. A written COMC image license

COMC photographs the specific copy consigned to them, and uses a manufacturer stock image only for some uncirculated items they received from the manufacturer. Their help page ["How to use our images"](https://www.comc.com/help/UsingImages) allows a share embed on a blog or an eBay listing. Their [user agreement](https://www.comc.com/UserAgreement) prohibits unauthorized reproduction or distribution of the materials. That page is not a license to store the files in PackPoints.

A separate written license would cover only cards COMC has actually scanned. Commons from 1986–1991 are widely consigned, so a license is the plausible way to fill holes in the five short sets. Short prints and cards they have never received would stay missing. This report did not count their inventory, so the uplift is not a number.

Cost: whatever COMC quotes for a bulk license. They do not publish one.
