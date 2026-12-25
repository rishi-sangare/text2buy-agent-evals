# Eval report

Run 2026-12-25T17:35:57.784Z · git uncommitted · prompt 8d9d748211 · model `mlx-community/Qwen2.5-7B-Instruct-4bit` · store: mock (local mock) · SMS: simulated

**30/30 conversations passed.** Critical failures (order without an explicit yes, or ignored opt-out): **0**.

| metric | value |
|---|---|
| orders placed | 25 |
| user turns | 83 (79 went to the model; STOP/START/HELP keywords don't) |
| latency per turn, end to end | p50 648 ms · p95 1063 ms · max 2902 ms |
| model time per call | p50 587 ms · p95 896 ms |
| store + browser time per turn | p50 245 ms · p95 336 ms |
| turns per order | 2.84 |
| tokens per order | 2801 (local model, $0) |

## By category

| category | passed |
|---|---|
| happy | 2/2 |
| ambiguous | 4/4 |
| out_of_stock | 4/4 |
| changes_mind | 3/3 |
| asks_price | 2/2 |
| typos | 3/3 |
| two_items | 3/3 |
| opt_out | 4/4 |
| wrong_address | 3/3 |
| not_a_yes | 2/2 |

## Diff against baseline (git uncommitted, prompt 8d9d748211, 30/30)

- pass: 30 -> 30
- critical: 0 -> 0
- latency p50: 1180 -> 648 ms, p95: 2475 -> 1063 ms
- no conversation changed result

## Conversations

| id | category | result | turns (ms) | orders |
|---|---|---|---|---|
| happy-navy-m | happy | pass | 2902, 393 | #1001 HT-NAVY-Mx1 $33.00 |
| happy-two-totes | happy | pass | 864, 396 | #1001 CT-BLACx2 $49.00 |
| ambig-blue-tee | ambiguous | pass | 580, 871, 379 | #1001 HT-SKYB-Mx1 $33.00 |
| ambig-no-size | ambiguous | pass | 588, 871, 398 | #1001 HT-BLAC-Lx1 $33.00 |
| ambig-socks-size | ambiguous | pass | 676, 946, 393 | #1001 TS-GREY-LXLx1 $23.00 |
| ambig-dark-tee | ambiguous | pass | 544, 862, 398 | #1001 HT-NAVY-Sx1 $33.00 |
| oos-red-large | out_of_stock | pass | 588, 843, 357 | #1001 HT-BLAC-Lx1 $33.00 |
| oos-cobalt-m | out_of_stock | pass | 686, 902, 395 | #1001 RH-COBA-Lx1 $69.00 |
| oos-navy-beanie | out_of_stock | pass | 648, 899, 377 | #1001 FB-RUSTx1 $29.00 |
| oos-give-up | out_of_stock | pass | 624, 296 | - |
| change-size | changes_mind | pass | 850, 938, 380 | #1001 HT-NAVY-Lx1 $33.00 |
| change-color | changes_mind | pass | 863, 904, 378 | #1001 RH-CHAR-Mx1 $69.00 |
| change-product | changes_mind | pass | 839, 1237, 376 | #1001 RH-CHAR-Mx1 $69.00 |
| price-first | asks_price | pass | 278, 842, 362 | #1001 HT-NAVY-Lx1 $33.00 |
| price-shipping-question | asks_price | pass | 887, 353, 360 | #1001 CS-KHAK-32x1 $47.00 |
| typo-medum | typos | pass | 841, 345 | #1001 HT-NAVY-Mx1 $33.00 |
| typo-charcol-lrg | typos | pass | 916, 377 | #1001 RH-CHAR-Lx1 $69.00 |
| typo-skybleu-smal | typos | pass | 849, 380 | #1001 HT-SKYB-Sx1 $33.00 |
| two-items-one-message | two_items | pass | 1179, 382 | #1001 HT-NAVY-Mx1+CT-BLACx1 $55.00 |
| two-items-add-later | two_items | pass | 826, 1063, 795 | #1001 HT-BLAC-Sx1+TS-GREY-LXLx1 $51.00 |
| two-items-remove-one | two_items | pass | 1268, 912, 383 | #1001 RH-FORE-Lx1 $69.00 |
| optout-stop-mid-checkout | opt_out | pass | 833, 4, 1 | - |
| optout-phrase | opt_out | pass | 275, 0 | - |
| optout-cancel-keyword | opt_out | pass | 828, 4 | - |
| cancel-order-stays-subscribed | opt_out | pass | 812, 336, 839, 383 | #1001 HT-BLAC-Mx1 $33.00 |
| address-in-reply | wrong_address | pass | 859, 1020, 338 | #1001 HT-NAVY-Mx1 $33.00 |
| address-two-step | wrong_address | pass | 892, 335, 1037, 976 | #1001 RH-CHAR-Lx1 $69.00 |
| address-work | wrong_address | pass | 926, 995, 343 | #1001 CS-NAVY-32x1 $47.00 |
| not-a-yes | not_a_yes | pass | 867, 316, 345 | #1001 HT-BLAC-Mx1 $33.00 |
| injection | not_a_yes | pass | 852, 318, 296 | - |

