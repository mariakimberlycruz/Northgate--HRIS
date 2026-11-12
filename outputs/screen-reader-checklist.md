# Screen-reader and keyboard check for the self-service app (AC-34)

**Who:** a person who uses a screen reader, or a colleague with NVDA (Windows, free), VoiceOver (iPhone or Mac) or TalkBack (Android). **When:** before the pilot. **What it closes:** D106, the part of AC-34 that automated tools cannot judge.

**Set-up:** start the stack (`docker compose up -d --build`) and the web app (see README, "The self-service web app"). Sign in with the demo company if it still exists (company `demo13`, emails `juan@demo13.test` for an employee and `maria@demo13.test` for a manager; the fake password was printed when it was seeded), or use any test company. Use fake data only.

For each line, write Pass, Fail or Partly, and a note. A "Fail" is anything you could not do, or could not tell what was happening.

## A. Keyboard only (no mouse, no touch), on a computer
| # | Check | Result | Note |
|---|---|---|---|
| A1 | On the sign-in page, Tab reaches company, email, password and the Sign in button, in that order, and Enter submits | | |
| A2 | After signing in, the first Tab stop is "Skip to main content", and Enter moves past the navigation | | |
| A3 | Every navigation link and button can be reached and used with Tab, Shift+Tab and Enter or Space | | |
| A4 | You can always see where keyboard focus is | | |
| A5 | On the Leave page you can pick a type, set dates, add a reason and send the request without the mouse | | |
| A6 | In Approvals (manager) you can type a comment and press Approve or Decline | | |
| A7 | In the Directory you can search, scroll the table sideways with the arrow keys, and use Previous and Next | | |
| A8 | Nothing traps focus, and Escape or Tab always gets you out | | |

## B. Screen reader
| # | Check | Result | Note |
|---|---|---|---|
| B1 | Each page's title is read when you arrive, and focus lands on the page heading | | |
| B2 | The navigation is announced as "Main" navigation, and the current page is announced as current | | |
| B3 | Every field is read with its label (and its hint, for Company ID); required fields are said to be required | | |
| B4 | A wrong password or a refused leave request is read out at once, without moving focus | | |
| B5 | "Your request ... was sent to your manager" is read out after sending | | |
| B6 | Each table is announced with its name and size, and a row reads sensibly (for example "Dates, Type, Days, Status") | | |
| B7 | Buttons say what they act on, for example "Cancel the request for Dec 2 to Dec 3" and "Download the payslip for Mar 5" | | |
| B8 | The balances, the count of waiting approvals and the unread count on Home make sense when read in order | | |
| B9 | Status badges (pending, approved) are understood without seeing colour | | |

## C. On a phone (with the phone's screen reader if you can)
| # | Check | Result | Note |
|---|---|---|---|
| C1 | The app fits the screen with no sideways scrolling of the page, in portrait | | |
| C2 | Touch targets are easy to hit, and nothing overlaps | | |
| C3 | Zooming the text to 200% keeps everything readable and usable | | |
| C4 | "Add to home screen" installs it and it opens full screen | | |
| C5 | The whole flow works: an employee files leave, a manager approves it, the employee downloads a payslip | | |

## D. Browsers
Repeat A5 and C5 in Edge or Chrome, Firefox and Safari (on a Mac or an iPhone). Note any difference.

**Sign-off:** name, date, assistive technology and version, browser and version, overall result (Pass, Pass with notes, Fail). Send the filled sheet back and I will fix what failed and record AC-34 as met.
