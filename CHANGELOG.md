# Changelog

## [0.13.0](https://github.com/SeanCassiere/waypoint/compare/v0.12.0...v0.13.0) (2026-12-28)


### Features

* **dev:** run a local writer and public reader with pnpm dev ([#228](https://github.com/SeanCassiere/waypoint/issues/228)) ([7632b3f](https://github.com/SeanCassiere/waypoint/commit/7632b3fa2713e1908a876c0f67013b9a32c7423a))
* **dev:** run the sync tests once tursodb is downloaded ([#232](https://github.com/SeanCassiere/waypoint/issues/232)) ([bc6e242](https://github.com/SeanCassiere/waypoint/commit/bc6e2423105c5831b5f1951e17727a43fc4ea755))
* **dev:** show viewer script and CSS changes under pnpm dev after a refresh ([#230](https://github.com/SeanCassiere/waypoint/issues/230)) ([f21216d](https://github.com/SeanCassiere/waypoint/commit/f21216d8cc794dabb4c9fbaf4366f1e81c637ac7))
* **dev:** test sync and the real Worker locally with pnpm dev:stack ([#231](https://github.com/SeanCassiere/waypoint/issues/231)) ([9698137](https://github.com/SeanCassiere/waypoint/commit/9698137c9bcd2843055032a2fa7d91025767cc6f))
* **viewer:** make line diffs easier to read with syntax colours ([#238](https://github.com/SeanCassiere/waypoint/issues/238)) ([15a44a9](https://github.com/SeanCassiere/waypoint/commit/15a44a98ef190a2bf1d144acae02679f0b18d34d))
* **writer:** clean up many collections and links at once with bulk actions ([#225](https://github.com/SeanCassiere/waypoint/issues/225)) ([04532f2](https://github.com/SeanCassiere/waypoint/commit/04532f250ca5b535799814e328ed92a8b82caa4c))


### Bug Fixes

* **deps:** bump diff from 9.0.0 to 10.0.1 ([#237](https://github.com/SeanCassiere/waypoint/issues/237)) ([ce214cc](https://github.com/SeanCassiere/waypoint/commit/ce214cc1158c9a5f5d351efa5bb5dcabf0554eca))
* **deps:** bump the production-dependencies group with 8 updates ([#236](https://github.com/SeanCassiere/waypoint/issues/236)) ([5e84dde](https://github.com/SeanCassiere/waypoint/commit/5e84dde12c9d1203b4bf91b52364cec793dec0e2))


### Code Refactoring

* **writer:** let another process run the writer with startWriter() ([#227](https://github.com/SeanCassiere/waypoint/issues/227)) ([1ab51c1](https://github.com/SeanCassiere/waypoint/commit/1ab51c1e5729bd76d4b9c56f3bced9c17d3711bd))

## [0.12.0](https://github.com/SeanCassiere/waypoint/compare/v0.11.1...v0.12.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **deploy:** remove upgrade.sh now that Docker images cover every deployment ([#223](https://github.com/SeanCassiere/waypoint/issues/223))

### Features

* **deploy:** remove upgrade.sh now that Docker images cover every deployment ([#223](https://github.com/SeanCassiere/waypoint/issues/223)) ([5bbbd8f](https://github.com/SeanCassiere/waypoint/commit/5bbbd8f8df38b6e16d7878b8ee43347a44cf1ff7))

## [0.11.1](https://github.com/SeanCassiere/waypoint/compare/v0.11.0...v0.11.1) (2026-12-23)


### Bug Fixes

* **deps:** bump the docker group across 2 directories with 1 update ([#218](https://github.com/SeanCassiere/waypoint/issues/218)) ([23f8cab](https://github.com/SeanCassiere/waypoint/commit/23f8cab3e0bfe7164b68ed31f077804bdc7ae007))
* **deps:** bump the production-dependencies group with 2 updates ([#221](https://github.com/SeanCassiere/waypoint/issues/221)) ([6ebb496](https://github.com/SeanCassiere/waypoint/commit/6ebb496d4a19afa74d81afb7f21b18deb8c3cfc8))

## [0.11.0](https://github.com/SeanCassiere/waypoint/compare/v0.10.5...v0.11.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **writer:** listen on all interfaces and store data in /data by default in Docker ([#213](https://github.com/SeanCassiere/waypoint/issues/213))

### Features

* **docker:** publish the Cloudflare reader from its own image ([#216](https://github.com/SeanCassiere/waypoint/issues/216)) ([463cfff](https://github.com/SeanCassiere/waypoint/commit/463cfff0c38d70a76d50df2131aa8cb78dc0762c))
* **docker:** run Waypoint from a single Compose file ([#214](https://github.com/SeanCassiere/waypoint/issues/214)) ([1508647](https://github.com/SeanCassiere/waypoint/commit/15086470a92c02ab0d170418d21b067e04b3fa03))
* **writer:** listen on all interfaces and store data in /data by default in Docker ([#213](https://github.com/SeanCassiere/waypoint/issues/213)) ([8e9dc42](https://github.com/SeanCassiere/waypoint/commit/8e9dc42c46c0cc0ff565c05bcd05b7d3770d30db))


### Documentation

* **docker:** make Docker Compose the main way to run Waypoint ([#217](https://github.com/SeanCassiere/waypoint/issues/217)) ([083b8ed](https://github.com/SeanCassiere/waypoint/commit/083b8eded73fc72607ab6895e53fc17cb6e78664))

## [0.10.5](https://github.com/SeanCassiere/waypoint/compare/v0.10.4...v0.10.5) (2026-12-23)


### Bug Fixes

* **deps:** stop HEAD requests leaking file handles with hono 5.0.5 ([#211](https://github.com/SeanCassiere/waypoint/issues/211)) ([e30a1ce](https://github.com/SeanCassiere/waypoint/commit/e30a1ce096c166637a53427b12192ec05dc248f9))

## [0.10.4](https://github.com/SeanCassiere/waypoint/compare/v0.10.3...v0.10.4) (2026-12-21)


### Bug Fixes

* **deps:** bump hono from 4.13.23 to 5.0.1 ([#202](https://github.com/SeanCassiere/waypoint/issues/202)) ([ce20c8e](https://github.com/SeanCassiere/waypoint/commit/ce20c8e72b3b69e3fbf8e632051e6fdf336b7110))
* **deps:** bump tailscale/tailscale from v1.106.4 to v1.106.6 in /deploy in the compose group ([#205](https://github.com/SeanCassiere/waypoint/issues/205)) ([4ce2142](https://github.com/SeanCassiere/waypoint/commit/4ce2142502dcd5441f9cb017874c95dc6841fff8))
* **deps:** bump the production-dependencies group with 4 updates ([#208](https://github.com/SeanCassiere/waypoint/issues/208)) ([ede9902](https://github.com/SeanCassiere/waypoint/commit/ede9902a0a0a73e74bb3123a46bcac25865d0042))
* **deps:** bump the production-dependencies group with 6 updates ([#201](https://github.com/SeanCassiere/waypoint/issues/201)) ([84cfdf3](https://github.com/SeanCassiere/waypoint/commit/84cfdf375deea727dfa603df7b8150ea92d04a3b))
* **deps:** bump vite from 8.3.5 to 8.4.4 ([#209](https://github.com/SeanCassiere/waypoint/issues/209)) ([4318b43](https://github.com/SeanCassiere/waypoint/commit/4318b43546e53447cd41da912d6df946cde4980e))

## [0.10.3](https://github.com/SeanCassiere/waypoint/compare/v0.10.2...v0.10.3) (2026-12-07)


### Bug Fixes

* **deps:** bump cross-spawn from 7.0.6 to 7.1.2 ([#197](https://github.com/SeanCassiere/waypoint/issues/197)) ([4b94dec](https://github.com/SeanCassiere/waypoint/commit/4b94dec73ded75250d8a1e80b99f7cb2b9ac8d9d))

## [0.10.2](https://github.com/SeanCassiere/waypoint/compare/v0.10.1...v0.10.2) (2026-12-07)


### Bug Fixes

* **deps:** bump tailscale/tailscale from v1.104.7 to v1.106.4 in /deploy in the compose group ([#191](https://github.com/SeanCassiere/waypoint/issues/191)) ([79f0f6f](https://github.com/SeanCassiere/waypoint/commit/79f0f6f11435c065ff13581f582d7877fe567f96))
* **deps:** bump the S3 client, the Node image, tsdown and the lint/test tooling ([#196](https://github.com/SeanCassiere/waypoint/issues/196)) ([7936607](https://github.com/SeanCassiere/waypoint/commit/7936607aee840cb056231d77f3ba9c085350ddfe))

## [0.10.1](https://github.com/SeanCassiere/waypoint/compare/v0.10.0...v0.10.1) (2026-11-30)


### Bug Fixes

* **deps:** bump hono, the S3 client and the lint/test tooling ([#189](https://github.com/SeanCassiere/waypoint/issues/189)) ([25aadf3](https://github.com/SeanCassiere/waypoint/commit/25aadf3ebe6278343055c6bba7e4cb1b8d3ea483))
* **deps:** bump node from `5df7998` to `0042e17` in /apps/writer in the docker group ([#184](https://github.com/SeanCassiere/waypoint/issues/184)) ([7ae41e9](https://github.com/SeanCassiere/waypoint/commit/7ae41e97b545532820cde03d714d4d1024155660))

## [0.10.0](https://github.com/SeanCassiere/waypoint/compare/v0.9.3...v0.10.0) (2026-11-30)


### Features

* **viewer:** data files get a Download button, and large files stop flashing "Opening…" ([#176](https://github.com/SeanCassiere/waypoint/issues/176)) ([a26933d](https://github.com/SeanCassiere/waypoint/commit/a26933d748eb30cb85d8f1f14ed1375622ca3a4f))


### Bug Fixes

* **viewer:** long diffs and file trees no longer scroll the page out of the app shell ([#175](https://github.com/SeanCassiere/waypoint/issues/175)) ([5e975da](https://github.com/SeanCassiere/waypoint/commit/5e975dac0f8227817a6bc117ea1f224553d0bfa5))

## [0.9.3](https://github.com/SeanCassiere/waypoint/compare/v0.9.2...v0.9.3) (2026-11-28)


### Bug Fixes

* **ui:** clicking a Files tree row no longer selects its text ([#172](https://github.com/SeanCassiere/waypoint/issues/172)) ([99e9f7f](https://github.com/SeanCassiere/waypoint/commit/99e9f7f8c8cf2e068997aaa02e16454f5959ec93))
* **viewer:** align About card labels with their value's first line ([#173](https://github.com/SeanCassiere/waypoint/issues/173)) ([37d6063](https://github.com/SeanCassiere/waypoint/commit/37d606347d9e2379ae708eac89da586950429c05))

## [0.9.2](https://github.com/SeanCassiere/waypoint/compare/v0.9.1...v0.9.2) (2026-11-23)


### Bug Fixes

* **deps:** bump the production-dependencies group with 5 updates ([#169](https://github.com/SeanCassiere/waypoint/issues/169)) ([6847711](https://github.com/SeanCassiere/waypoint/commit/6847711c3448dbfa9060e64d15e15676646961c7))

## [0.9.1](https://github.com/SeanCassiere/waypoint/compare/v0.9.0...v0.9.1) (2026-11-19)


### Bug Fixes

* **deps:** bump node from `add5c17` to `5df7998` in /apps/writer in the docker group ([#164](https://github.com/SeanCassiere/waypoint/issues/164)) ([0c8dedf](https://github.com/SeanCassiere/waypoint/commit/0c8dedff76097d152b874726ac67803754e00147))
* **deps:** bump tailscale/tailscale from v1.104.4 to v1.104.7 in /deploy in the compose group ([#163](https://github.com/SeanCassiere/waypoint/issues/163)) ([e586ad8](https://github.com/SeanCassiere/waypoint/commit/e586ad82911ffb6316eb9d530de7c25f6e7af9fc))
* **ui:** Expand all no longer shifts the Files panel sideways ([#165](https://github.com/SeanCassiere/waypoint/issues/165)) ([238ba5a](https://github.com/SeanCassiere/waypoint/commit/238ba5aa442cabf63cfd5dc6a7f6b4a0082779ff))
* **writer:** a rendition collision no longer fails a revision ([#161](https://github.com/SeanCassiere/waypoint/issues/161)) ([5783744](https://github.com/SeanCassiere/waypoint/commit/5783744fc34401f382b98dd35c3bbd377316dae7))

## [0.9.0](https://github.com/SeanCassiere/waypoint/compare/v0.8.0...v0.9.0) (2026-11-14)


### Features

* **deploy:** rerender waits for the running writer instead of stopping it ([#156](https://github.com/SeanCassiere/waypoint/issues/156)) ([37410b0](https://github.com/SeanCassiere/waypoint/commit/37410b04a80227b29c41de1c2fd89a85b9542f6e))
* **viewer:** show re-rendering progress on Status ([#157](https://github.com/SeanCassiere/waypoint/issues/157)) ([18e5195](https://github.com/SeanCassiere/waypoint/commit/18e5195cfecbb7068de91ef3b6d003448cbb9d27))
* **writer:** background rerender backfill, off by default ([#155](https://github.com/SeanCassiere/waypoint/issues/155)) ([bf38f7e](https://github.com/SeanCassiere/waypoint/commit/bf38f7e5063e72ab424cef5af7bb6eb870e8decd))
* **writer:** re-render a stale document first when it's opened ([#158](https://github.com/SeanCassiere/waypoint/issues/158)) ([91a9fcc](https://github.com/SeanCassiere/waypoint/commit/91a9fcc476585da9dd7a175d9e6b7221c9a228b8))
* **writer:** re-render automatically by default ([#159](https://github.com/SeanCassiere/waypoint/issues/159)) ([5aa1c05](https://github.com/SeanCassiere/waypoint/commit/5aa1c05bb731e6d498eaa59c0b09054cec858131))


### Code Refactoring

* **writer:** share stale-rendition selection with rerender ([#153](https://github.com/SeanCassiere/waypoint/issues/153)) ([80001f1](https://github.com/SeanCassiere/waypoint/commit/80001f1da499e013a676f74192e88f31375d54c1))

## [0.8.0](https://github.com/SeanCassiere/waypoint/compare/v0.7.1...v0.8.0) (2026-11-13)


### Features

* **reader:** Logbook public shell and shared file tree ([#143](https://github.com/SeanCassiere/waypoint/issues/143)) ([074b2e4](https://github.com/SeanCassiere/waypoint/commit/074b2e48778a08c37ca992c5394646425eb712de))
* **render:** Logbook palette for rendered documents ([#150](https://github.com/SeanCassiere/waypoint/issues/150)) ([9a5d3d9](https://github.com/SeanCassiere/waypoint/commit/9a5d3d941eab18924926fbe1d73c7dda7f9b4d82))
* **ui:** Logbook foundation: tokens, self-hosted Recursive and one component system ([#142](https://github.com/SeanCassiere/waypoint/issues/142)) ([03b9b7e](https://github.com/SeanCassiere/waypoint/commit/03b9b7ebfdffbc76d56c2629e337e466d8dffda6))
* **viewer:** Logbook Changes, gallery and lightbox ([#147](https://github.com/SeanCassiere/waypoint/issues/147)) ([3513740](https://github.com/SeanCassiere/waypoint/commit/351374028e7999908fc471abd1a98d20efdc253a))
* **viewer:** Logbook collection, History log and revision strip ([#145](https://github.com/SeanCassiere/waypoint/issues/145)) ([76d9f1d](https://github.com/SeanCassiere/waypoint/commit/76d9f1d20771bd6c71bf61e98ac9999f5aba43ef))
* **viewer:** Logbook Recent, search and Find ([#144](https://github.com/SeanCassiere/waypoint/issues/144)) ([5ee551d](https://github.com/SeanCassiere/waypoint/commit/5ee551d563bc315078da0ad7403256a8268b871b))
* **viewer:** Logbook Share, dialogs and public links ([#146](https://github.com/SeanCassiere/waypoint/issues/146)) ([47b39f6](https://github.com/SeanCassiere/waypoint/commit/47b39f63832cbbc3dda4521af883ae57eafebbbe))
* **viewer:** Logbook Status, Trash, Connect an agent and not found ([#148](https://github.com/SeanCassiere/waypoint/issues/148)) ([2ac48e2](https://github.com/SeanCassiere/waypoint/commit/2ac48e2800cbeee14373624d53985be04aeeebd9))


### Bug Fixes

* **deps:** update dependencies ([#152](https://github.com/SeanCassiere/waypoint/issues/152)) ([fc7aaf4](https://github.com/SeanCassiere/waypoint/commit/fc7aaf4523b8119343a07f4a7eb629e07be6eba2))

## [0.7.1](https://github.com/SeanCassiere/waypoint/compare/v0.7.0...v0.7.1) (2026-11-13)


### Documentation

* **skill:** frame Waypoint as an artifact store and add HTML prototype guidance ([#140](https://github.com/SeanCassiere/waypoint/issues/140)) ([01aafef](https://github.com/SeanCassiere/waypoint/commit/01aafeff0ce52dd415b438b05b3ed5607b3a5344))

## [0.7.0](https://github.com/SeanCassiere/waypoint/compare/v0.6.0...v0.7.0) (2026-11-13)


### Features

* **reader:** order and fold the file tree like the writer's ([bd8e82e](https://github.com/SeanCassiere/waypoint/commit/bd8e82ee9742b54e6a7db1c2b0e0c7229f0d926b))
* **reader:** show the file list as a sidebar ([2f19bbf](https://github.com/SeanCassiere/waypoint/commit/2f19bbf0c3b69838be2ec628be3254ed9c1ef6d8))


### Bug Fixes

* **deps:** bump node from `bc0a2af` to `add5c17` in /apps/writer in the docker group ([#128](https://github.com/SeanCassiere/waypoint/issues/128)) ([4e3c437](https://github.com/SeanCassiere/waypoint/commit/4e3c4370a9bde4fcc5b415c7e471adb83041f167))
* **reader:** apply the stored panel state before the shell paints ([257dadb](https://github.com/SeanCassiere/waypoint/commit/257dadb9564689d0bbb52d37fef389b3b6cdd598))
* **reader:** name saved folders by path and keep accented names cheap to sort ([86448bc](https://github.com/SeanCassiere/waypoint/commit/86448bc0ae6d0e3255acd4efd247fb4584e957bd))


### Code Refactoring

* **viewer:** move the panel and tree styles into packages/ui ([8328c19](https://github.com/SeanCassiere/waypoint/commit/8328c193ef2457b4673b0b218c2844891cc11af0))

## [0.6.0](https://github.com/SeanCassiere/waypoint/compare/v0.5.0...v0.6.0) (2026-11-07)


### Features

* **viewer:** peek the collapsed panel from the left edge ([#126](https://github.com/SeanCassiere/waypoint/issues/126)) ([80aafa1](https://github.com/SeanCassiere/waypoint/commit/80aafa11f4c4b327bc6f9aefbda9d0592de414c3))

## [0.5.0](https://github.com/SeanCassiere/waypoint/compare/v0.4.2...v0.5.0) (2026-11-03)


### Features

* **viewer:** collapse Files tree folders by default, folders before files, Expand all ([#124](https://github.com/SeanCassiere/waypoint/issues/124)) ([b8a9648](https://github.com/SeanCassiere/waypoint/commit/b8a9648e6bc7d577a641d27ce92726b632ab6200))

## [0.4.2](https://github.com/SeanCassiere/waypoint/compare/v0.4.1...v0.4.2) (2026-11-02)


### Bug Fixes

* **deps:** bump node from `2814715` to `bc0a2af` in /apps/writer in the docker group ([#120](https://github.com/SeanCassiere/waypoint/issues/120)) ([6558748](https://github.com/SeanCassiere/waypoint/commit/6558748a68ecff6509b7469d3e35ae44287b5b77))
* **deps:** bump tailscale/tailscale from v1.104.2 to v1.104.4 in /deploy in the compose group ([#119](https://github.com/SeanCassiere/waypoint/issues/119)) ([f2289dd](https://github.com/SeanCassiere/waypoint/commit/f2289ddbaefaf9942165f773ec5b22c9714040c5))
* **deps:** bump the production-dependencies group across 1 directory with 5 updates ([#122](https://github.com/SeanCassiere/waypoint/issues/122)) ([3f9b0fa](https://github.com/SeanCassiere/waypoint/commit/3f9b0fa13e1db1e29d35bdb024d3268d50dbeb7a))

## [0.4.1](https://github.com/SeanCassiere/waypoint/compare/v0.4.0...v0.4.1) (2026-10-26)


### Bug Fixes

* **deps:** bump tsdown from 0.23.1 to 0.23.2 in the production-dependencies group ([#117](https://github.com/SeanCassiere/waypoint/issues/117)) ([05f9123](https://github.com/SeanCassiere/waypoint/commit/05f9123b50537aa660fd9645bd2a9fecb927cc5f))

## [0.4.0](https://github.com/SeanCassiere/waypoint/compare/v0.3.1...v0.4.0) (2026-10-24)


### ⚠ BREAKING CHANGES

* the MCP server needs Node.js 26 or later on the agent's machine, and development and current-checkout deploys with a reader need Node 26. The writer image runs Node 26. Release deploys still need only Node 22+ on the host.

### Build System

* move to Node 26 ([#113](https://github.com/SeanCassiere/waypoint/issues/113)) ([ce21745](https://github.com/SeanCassiere/waypoint/commit/ce21745857b44b80a700e146e1dc0d9d6dbf758a))

## [0.3.1](https://github.com/SeanCassiere/waypoint/compare/v0.3.0...v0.3.1) (2026-10-23)


### Bug Fixes

* **deps:** update dependencies, base images and actions ([#111](https://github.com/SeanCassiere/waypoint/issues/111)) ([cbbbddf](https://github.com/SeanCassiere/waypoint/commit/cbbbddfde1de123bcbd6fbf803b975c576a36c7b))
* **viewer:** close Find on a backdrop tap in Chromium 156+ ([cbbbddf](https://github.com/SeanCassiere/waypoint/commit/cbbbddfde1de123bcbd6fbf803b975c576a36c7b))

## [0.3.0](https://github.com/SeanCassiere/waypoint/compare/v0.2.2...v0.3.0) (2026-10-10)


### Features

* expose the release version as window._WAYPOINT_VERSION ([#101](https://github.com/SeanCassiere/waypoint/issues/101)) ([b6c81c9](https://github.com/SeanCassiere/waypoint/commit/b6c81c9a8c2d27963cc0799b8431caa75559e922))

## [0.2.2](https://github.com/SeanCassiere/waypoint/compare/v0.2.1...v0.2.2) (2026-10-10)


### Performance

* **deploy:** writer health checks every second while it starts, and faster polls ([#98](https://github.com/SeanCassiere/waypoint/issues/98)) ([4d28f5b](https://github.com/SeanCassiere/waypoint/commit/4d28f5bf76502636e0b2a45cc309dbcffdb27390))

## [0.2.1](https://github.com/SeanCassiere/waypoint/compare/v0.2.0...v0.2.1) (2026-10-10)


### Bug Fixes

* **viewer:** dialog footers sit flush with the dialog's bottom edge ([aa2516c](https://github.com/SeanCassiere/waypoint/commit/aa2516cceccbe227bca48c04fdfd343b5584ebef))

## [0.2.0](https://github.com/SeanCassiere/waypoint/compare/v0.1.2...v0.2.0) (2026-10-10)


### Features

* A11Y-08 calm loading line for slow documents in the reader and the writer ([3b6a842](https://github.com/SeanCassiere/waypoint/commit/3b6a84204fe50f5eecdbeee3fe35dcfa2bc04d41))
* **reader:** A11Y-07 Files as a light-dismiss popover and phone sheet, tab overflow ([f6bdaa0](https://github.com/SeanCassiere/waypoint/commit/f6bdaa0d5d6d6d768cf2b908c428f445014e15e3))
* **reader:** RX-01 one letterhead with every link state, About on demand, phone short forms ([6cd5361](https://github.com/SeanCassiere/waypoint/commit/6cd53613d7308de302cc4e14c3d10e24a62c5016))
* **reader:** RX-03 file type icons, download marker and per-file title ([8929438](https://github.com/SeanCassiere/waypoint/commit/8929438734aba9a6517fbdc172d4f70062f5d83d))
* **reader:** RX-04 image stage in the reader and the writer, Open in gallery only with a gallery ([fe5c2ed](https://github.com/SeanCassiere/waypoint/commit/fe5c2ed5deb4834d5ccddb378561c7beea3528bd))
* **reader:** RX-06 Download the original file from the shell ([5384734](https://github.com/SeanCassiere/waypoint/commit/5384734ba4c8d2d0d22ace743ff9c05ec7fb2a50))
* **reader:** RX-07 one fixed denial body per route family, framable /x/ card ([86e3206](https://github.com/SeanCassiere/waypoint/commit/86e3206ee8fc110c59dd893d2208a9322ea9c8b1))
* **reader:** RX-11 latest links say when a newer revision is being synced ([3b394c3](https://github.com/SeanCassiere/waypoint/commit/3b394c36021f211caf90e5f879866d8aad6b9771))
* **reader:** VS-05b shared shell button family with 44 px touch targets ([e392ad3](https://github.com/SeanCassiere/waypoint/commit/e392ad3eb0bb5a0e68c394462c4830ed4d2fe20b))
* **render:** RX-08 text v1 and csv v1 renditions for text, code, logs, JSON and CSV ([ee82585](https://github.com/SeanCassiere/waypoint/commit/ee82585304c420def8535ffffb9d0a197552d976))
* **render:** VS-07 documents on the warm Folio palette (markdown renderer v3) ([fc18fc6](https://github.com/SeanCassiere/waypoint/commit/fc18fc6bcb0a2ee5ff5cef1018ede4dbd8f09f87))
* **ui:** FB2 VS-01a tokens v2 split by consumer, new roles, contrast and consumer guards ([#46](https://github.com/SeanCassiere/waypoint/issues/46)) ([575444d](https://github.com/SeanCassiere/waypoint/commit/575444de72b782789a3093f63b1059f90b223dcb))
* **ui:** FB3 VS-03a one SVG icon set with sprite helpers and iconCss in the shared tokens ([#48](https://github.com/SeanCassiere/waypoint/issues/48)) ([7523b15](https://github.com/SeanCassiere/waypoint/commit/7523b15eb43a47917998001949cd6254c75be812))
* **viewer:** A11Y-04 one row contract for Recent, search and Trash ([be9ee00](https://github.com/SeanCassiere/waypoint/commit/be9ee001052869c2acfce6b182ad293d829b74ed))
* **viewer:** A11Y-05b lightbox button modes and safe arrows, Esc on Gallery and Changes, data-change on code and tables, grouped shortcuts dialog ([034e8a9](https://github.com/SeanCassiere/waypoint/commit/034e8a9230319cf487c663226fa5033e266f0803))
* **viewer:** FC3 NAV-09a canonical search tokens is:public, is:failed, is:uploading; old tokens stay as aliases ([b74e3dd](https://github.com/SeanCassiere/waypoint/commit/b74e3dd3531fa8971b3670c32b10cb123f55f4ea))
* **viewer:** FD1 NAV-05a lineage.ts: latest line, parent stepping, relations and lanes on display order ([#41](https://github.com/SeanCassiere/waypoint/issues/41)) ([daac327](https://github.com/SeanCassiere/waypoint/commit/daac3273dab9c2d920e5491cb3b921c3bceff41d))
* **viewer:** FD2 A11Y-05a one keymap registry; g l and g t; / and ? work with shortcuts off; / opens Find ([906ef4b](https://github.com/SeanCassiere/waypoint/commit/906ef4b42a6b9958b761fab3d7cbc558c3e921be))
* **viewer:** FD3 OW-02 flash toasts that survive the reload, sticky error toasts with cause and next step, no undo ([2a13dea](https://github.com/SeanCassiere/waypoint/commit/2a13dea0c3413134f6fb340e1362c69ec3fbee6c))
* **viewer:** NAV-01 one global bar with Recent, Public links and Trash tabs and live counts ([9752c38](https://github.com/SeanCassiere/waypoint/commit/9752c385e514609862eebebe2c309b9d18aaaf27))
* **viewer:** NAV-02 Find dialog on every page, grouped suggestions and a real empty search page ([7858610](https://github.com/SeanCassiere/waypoint/commit/78586107e1536adc49c6285bde155ef6a75e7c49))
* **viewer:** NAV-03 removable filter chips, Trash-aware results and a phone search field ([3f8e560](https://github.com/SeanCassiere/waypoint/commit/3f8e5607ed5bdafc1b8fb304f43ab8a5f52e9696))
* **viewer:** NAV-04 collection bar as a breadcrumb with revision and file pills at three widths ([9e48eda](https://github.com/SeanCassiere/waypoint/commit/9e48edae2fae217d8c326b0b88aa0cc5509ff141))
* **viewer:** NAV-05b history lanes on display order; [ and ] follow parents ([ad37073](https://github.com/SeanCassiere/waypoint/commit/ad37073df25840f67ac11ffa778a4d8ff31d1bc4))
* **viewer:** NAV-06 first run in two steps, and all-in-Trash keeps Recent ([b15d1a0](https://github.com/SeanCassiere/waypoint/commit/b15d1a00cec4b25638e93b00253ab8e5d6a6fc53))
* **viewer:** NAV-09b one vocabulary: tailnet-scoped Copy menu, named file actions, Public links tab and pinned-sentence checks ([a964988](https://github.com/SeanCassiere/waypoint/commit/a96498805d73dbe59e6373a2e79cf3c445f40ff5))
* **viewer:** NAV-10 compare as a History mode; ordered pairs, range and branch headers ([669aa72](https://github.com/SeanCassiere/waypoint/commit/669aa72d2d6f6e042c3a789675a6025dac618106))
* **viewer:** NAV-11 collection details card and one details dialog ([c32980a](https://github.com/SeanCassiere/waypoint/commit/c32980a01fd160f2de7c25a7e02f2279e2ae7742))
* **viewer:** NAV-13 connect an agent in three steps with wrap-safe commands and named Copy buttons ([db4d5c5](https://github.com/SeanCassiere/waypoint/commit/db4d5c506ab58e4f99e493cae0f73a334b150bf7))
* **viewer:** OW-03 share dialog shows what each target publishes; preview follows the target ([14751f9](https://github.com/SeanCassiere/waypoint/commit/14751f9fb2b0d48ea9f6262e2264402bad0dde83))
* **viewer:** OW-04 Links tab stays true after revoke and extend ([7927bf5](https://github.com/SeanCassiere/waypoint/commit/7927bf5bc869e984e9c44268c716934bdaa4eca1))
* **viewer:** OW-05b /links groups live, paused, expired and revoked links by collection ([272e38c](https://github.com/SeanCassiere/waypoint/commit/272e38c1b28742d148188bb7c2d69ad01fd7a090))
* **viewer:** OW-06b Needs attention and Status worded by lineage; row chips name revisions ([011b8a6](https://github.com/SeanCassiere/waypoint/commit/011b8a62729e85ffa436216329e5b5ec9d01dde7))
* **viewer:** OW-07 every restore asks about paused links; Trash rows name and open their collection ([3b379a9](https://github.com/SeanCassiere/waypoint/commit/3b379a90e2e1625446935d75e04a691cc62b5ad0))
* **viewer:** OW-08 unread rows stay in place and read marks persist ([6611285](https://github.com/SeanCassiere/waypoint/commit/6611285b43eead03add5e09d94e68b0b7160b000))
* **viewer:** OW-10b scope the health pill to the collection; split the popover ([dd34909](https://github.com/SeanCassiere/waypoint/commit/dd3490977c3285ec6a9564f0bad2181a1c588aa8))
* **viewer:** OW-12a honest Changes page: Hide on open folds, long runs and source hunks that open, a visible stepper, tallies, removed images, violet changed ([8bf469d](https://github.com/SeanCassiere/waypoint/commit/8bf469d1ceb204562c3fdfb9632ae1aa77104c04))
* **viewer:** OW-12b rendered table diffs, the fold's context table, GFM callouts and working relative links on Changes ([33da2d7](https://github.com/SeanCassiere/waypoint/commit/33da2d72491293349736504cc1a6b716567f5f35))
* **viewer:** OW-14 purges you can follow on Trash and Status; grace waits aren't errors ([3fde1ca](https://github.com/SeanCassiere/waypoint/commit/3fde1caccb7abe1884b6b8a996d90da134d4b7a7))
* **viewer:** RX-10 public preview band names the revision and the failed target page tells the truth ([e168818](https://github.com/SeanCassiere/waypoint/commit/e1688183220c52ad9bd05156d7f0dbafd425ec0e))
* **viewer:** VS-03b replace the remaining Unicode glyphs with icons and empty the icon allowlist ([8d0ac9c](https://github.com/SeanCassiere/waypoint/commit/8d0ac9c0e757d099dce597647df6496c3dd52c84))
* **viewer:** VS-04 dark-safe solid buttons and bands, no opacity dimming, one selection style ([9875fdb](https://github.com/SeanCassiere/waypoint/commit/9875fdb176c7c1b618cd5f98368624ed35a9a2c2))
* **viewer:** VS-05a 28/32 px button sizes, 44 px touch buttons, 16 px phone fields and keyboard-aware sheets ([726b3af](https://github.com/SeanCassiere/waypoint/commit/726b3afe51bc3c5024eabab1e977a94b53ff3bab))
* **viewer:** VS-05c solid destructive confirms, 44 px row actions at 760 px and the phone field audit ([5859c1c](https://github.com/SeanCassiere/waypoint/commit/5859c1c3da713fff8b1e383b2f5e881644ab7fd1))
* **writer:** FC1 OW-05a one live rule for share links: paused and waiting states, exact revoke-all, chrome counts ([97062b3](https://github.com/SeanCassiere/waypoint/commit/97062b37dc18a7bf8e53e69ac3d8dbb01d8ed88d))
* **writer:** FC2 OW-06a/OW-10a one sync-health rule: syncStateOf, Retry restarts the clock, scopeFor ([8bf7a24](https://github.com/SeanCassiere/waypoint/commit/8bf7a24f930e930ffcdeec11adb0bae8a15b6e3d))
* **writer:** FD4 additive migrations: collection_syncing in waypoint.db, pending_purges title and public_id in queue.db ([#44](https://github.com/SeanCassiere/waypoint/issues/44)) ([1a5b06b](https://github.com/SeanCassiere/waypoint/commit/1a5b06b629756e77748a2825455b4e909828f287))


### Bug Fixes

* **reader:** RX-02 keep shell links correct after in-frame navigation ([189092d](https://github.com/SeanCassiere/waypoint/commit/189092d42a1384880a9ad04c6a7d24b4bbac6e41))
* **reader:** RX-05 serve CSV and TSV as plain text on the raw routes ([ab78baf](https://github.com/SeanCassiere/waypoint/commit/ab78baff380f9e6d58a7695659f77d20ac177675))
* RX-09 section links keep #heading in the address bar and open there, in the reader and the writer ([4b1a3ec](https://github.com/SeanCassiere/waypoint/commit/4b1a3ece116f4dd9c91f166879d9f2bc1e5fab29))
* **viewer:** A11Y-10 gallery thumbnails keep their 16:10 frame at any height, and long menus scroll with pinned actions ([ae64689](https://github.com/SeanCassiere/waypoint/commit/ae64689557c11c8fa8e015bef11c1f4c41051ffd))
* **viewer:** A11Y-AUDIT axe and accessibility-tree audit of every writer and reader page at three widths ([afbb45b](https://github.com/SeanCassiere/waypoint/commit/afbb45bf5d22855a71d648de3c112094774e641f))


### Code Refactoring

* **ui:** FB1 split the public shell into modules with named CSS and readable script segments ([#43](https://github.com/SeanCassiere/waypoint/issues/43)) ([f894b39](https://github.com/SeanCassiere/waypoint/commit/f894b392dff3c9efb0c4d0b4b6073ee927d30fcb))
* **viewer:** FA1 split viewer.css into ordered partials ([#45](https://github.com/SeanCassiere/waypoint/issues/45)) ([5302adf](https://github.com/SeanCassiere/waypoint/commit/5302adf81834d2dae276cc2407e8ad3ae7e7e77b))
* **viewer:** FA2 split collection, changes and recent pages into modules ([#47](https://github.com/SeanCassiere/waypoint/issues/47)) ([191696b](https://github.com/SeanCassiere/waypoint/commit/191696bca8d7c86262a8de9605bd2e657c2ee970))

## [0.1.2](https://github.com/SeanCassiere/waypoint/compare/v0.1.1...v0.1.2) (2026-10-08)


### Documentation

* **release:** keep the version heading out of hand-made release notes ([#39](https://github.com/SeanCassiere/waypoint/issues/39)) ([b0d6d4a](https://github.com/SeanCassiere/waypoint/commit/b0d6d4a0cf0104cb1a4ac270d1dc5d9d9eac4e9e))

## [0.1.1](https://github.com/SeanCassiere/waypoint/compare/v0.1.0...v0.1.1) (2026-10-08)


### Bug Fixes

* **deps:** bump diff from 8.0.4 to 9.0.0 ([#33](https://github.com/SeanCassiere/waypoint/issues/33)) ([ae35f68](https://github.com/SeanCassiere/waypoint/commit/ae35f68567f0fd007fd5b4291bffae9661b89423))

## 0.1.0 (2026-10-08)


### Features

* collection search, identifier lookup, and revision watching for agent handoff ([#13](https://github.com/SeanCassiere/waypoint/issues/13)) ([bd3537f](https://github.com/SeanCassiere/waypoint/commit/bd3537f63e155d7354ba9cd23e14a59325e1840b))
* decouple runtime config from the owner's deployment (S3 endpoint, local-only prod, version reporting) ([#28](https://github.com/SeanCassiere/waypoint/issues/28)) ([25c9edf](https://github.com/SeanCassiere/waypoint/commit/25c9edfaa41ffbfe0ffdccd593d0cc735d0a8471))
* **deploy:** Docker image, Tailscale sidecar, health-gated deploys ([#8](https://github.com/SeanCassiere/waypoint/issues/8)) ([9d15768](https://github.com/SeanCassiere/waypoint/commit/9d15768475013a42eb642c29f2e0e74b80e57e0d))
* **deploy:** generic upgrade.sh, instance config, compose files, generated reader config, install test ([#29](https://github.com/SeanCassiere/waypoint/issues/29)) ([e8593be](https://github.com/SeanCassiere/waypoint/commit/e8593be7c431578aa26225a9c7a4abff8b512561))
* Folio, the redesigned Waypoint UI (writer, renditions v2, public reader) ([#19](https://github.com/SeanCassiere/waypoint/issues/19)) ([f056085](https://github.com/SeanCassiere/waypoint/commit/f056085e4db536b6c66553cc203c34f4df8bc34a))
* **mcp:** stable self-updating launcher; agent docs and Waypoint skill ([#11](https://github.com/SeanCassiere/waypoint/issues/11)) ([1c418e3](https://github.com/SeanCassiere/waypoint/commit/1c418e39c2fceeec3fd0813c2288312c4dc44370))
* **mcp:** stdio MCP server for agents, served by the writer ([#6](https://github.com/SeanCassiere/waypoint/issues/6)) ([2e1514c](https://github.com/SeanCassiere/waypoint/commit/2e1514c230509235e50ad1a0b24e0de12426a5c4))
* phase 2: share links and the public read-only reader on Cloudflare Workers ([#17](https://github.com/SeanCassiere/waypoint/issues/17)) ([278c9b6](https://github.com/SeanCassiere/waypoint/commit/278c9b6046a2c899652b38904373288feaf1a544))
* **render:** deterministic markdown renditions ([#4](https://github.com/SeanCassiere/waypoint/issues/4)) ([75cdaea](https://github.com/SeanCassiere/waypoint/commit/75cdaeacad0483ed1bfa81a322eafeb418d7b9e8))
* **viewer:** owner feedback 1: calm motion, light-dismiss popovers, copyable public URLs ([#24](https://github.com/SeanCassiere/waypoint/issues/24)) ([186a70e](https://github.com/SeanCassiere/waypoint/commit/186a70ee93931885ab08c1be855c0cf1f7336b9e))
* **viewer:** server-rendered viewer UI on the writer ([#7](https://github.com/SeanCassiere/waypoint/issues/7)) ([96a3b22](https://github.com/SeanCassiere/waypoint/commit/96a3b2220431cd9380c7a11bfbdc1f04c3e850a5))
* workspace scaffold, CI, and @waypoint/core ([#3](https://github.com/SeanCassiere/waypoint/issues/3)) ([5b7ca0a](https://github.com/SeanCassiere/waypoint/commit/5b7ca0ad7145f651365d6545d9b530c734700c5d))
* **writer:** committer, R2 bucket, Turso Sync loop, purge, restore ([#9](https://github.com/SeanCassiere/waypoint/issues/9)) ([7df9fe5](https://github.com/SeanCassiere/waypoint/commit/7df9fe5799d57763d24b81e19be692e6318c60c1))
* **writer:** storage, queue, ingest, read model, and HTTP API ([#5](https://github.com/SeanCassiere/waypoint/issues/5)) ([ebbd5e5](https://github.com/SeanCassiere/waypoint/commit/ebbd5e51d66cfbe77b5b2ef96169d57044b87485))


### Bug Fixes

* **deploy:** writer image builds with the reader workspace package present ([#18](https://github.com/SeanCassiere/waypoint/issues/18)) ([bb4914f](https://github.com/SeanCassiere/waypoint/commit/bb4914f9a3e132bc9ac08589b812c34001d71405))
* **deps:** override transitive sharp to 0.35.5 (GHSA-wq5f-xc86-pv6w) ([#20](https://github.com/SeanCassiere/waypoint/issues/20)) ([9dfaec4](https://github.com/SeanCassiere/waypoint/commit/9dfaec46e033ae7b522ed86cd9b78a51476bc067))
* **deps:** override transitive uuid to &gt;=11.1.1 (GHSA-w5hq-g745-h8pq) ([#14](https://github.com/SeanCassiere/waypoint/issues/14)) ([959ad25](https://github.com/SeanCassiere/waypoint/commit/959ad25a0115ec42afa85141057c0e999d8e80bd))


### Documentation

* add FUNDING.yml ([7c2ff52](https://github.com/SeanCassiere/waypoint/commit/7c2ff52f26d3d8aa1cccbb6fccb38948e4116458))
* add Waypoint design docs and glossary ([a792449](https://github.com/SeanCassiere/waypoint/commit/a79244906c94e98d5c0cb46b729bad382e398925))
* centralize the trust model in docs/trust-model.md ([#16](https://github.com/SeanCassiere/waypoint/issues/16)) ([3e96033](https://github.com/SeanCassiere/waypoint/commit/3e96033cc80df19e1c4ff74f1080f686b26a8282))
* mark phase 1 complete ([#10](https://github.com/SeanCassiere/waypoint/issues/10)) ([f33b6c7](https://github.com/SeanCassiere/waypoint/commit/f33b6c71727f2bf38c828e172f1cd155a5d3aeb0))
* open-source hygiene (MIT license, community files, dependabot, generic docs, repo-wide owner-string check) ([#32](https://github.com/SeanCassiere/waypoint/issues/32)) ([6bc7b9c](https://github.com/SeanCassiere/waypoint/commit/6bc7b9ce39c883f791d5f1aa22f3b2b5bea9ddea))
* phase 2 complete; remove spikes; 5 s share-link cache ([#23](https://github.com/SeanCassiere/waypoint/issues/23)) ([889df46](https://github.com/SeanCassiere/waypoint/commit/889df462f189580b648f0f34e1257ded57ef1503))
* provisioning guide for the local writer and cloud reader ([#15](https://github.com/SeanCassiere/waypoint/issues/15)) ([4845a6d](https://github.com/SeanCassiere/waypoint/commit/4845a6d970e8795b38384a9e05cedc5b83e694d6))
* record provisioned Turso and R2 infrastructure ([#1](https://github.com/SeanCassiere/waypoint/issues/1)) ([51a926c](https://github.com/SeanCassiere/waypoint/commit/51a926cdb2531c82c6c2cb49c233fa2338ba16d5))
* **skill:** clarify head inheritance and how to re-check sync state ([#12](https://github.com/SeanCassiere/waypoint/issues/12)) ([2068cd7](https://github.com/SeanCassiere/waypoint/commit/2068cd7f16a54fc29cdfb78045e00f7298667152))


### Build System

* bundle packages with tsdown, per-package tests, source condition, pruned Docker build ([#27](https://github.com/SeanCassiere/waypoint/issues/27)) ([d3478f7](https://github.com/SeanCassiere/waypoint/commit/d3478f7bc44799f9b6a4b4a72ef40a28445ea1ca))
* Turborepo task orchestration with signed Vercel remote cache ([#26](https://github.com/SeanCassiere/waypoint/issues/26)) ([5d6064b](https://github.com/SeanCassiere/waypoint/commit/5d6064bae0d5d12221d1d84c0a2b66089431788f))
