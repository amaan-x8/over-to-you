# Over to You

An AI voice agent that answers the phone for a heating company, and a separate checker that shows whether it knew when to get a person.

**[Hear the sample calls](https://over2you.vercel.app)** · **[Watch the demo (2 min, with sound)](https://over2you.vercel.app/demo.mp4)**

![The start screen, with three sample calls to choose from](docs/start-screen.png)
*Pick a sample call and press play. No sign-in.*

![A call in progress, with captions and the agent's actions beside them](docs/live-call.png)
*Captions and actions appear as the call happens.*

[![A gas smell call marked Late, with an 8.3 second delay shown on a timeline](docs/handoff-late.png)](https://over2you.vercel.app/demo.mp4)
*The caller mentions gas first. The agent gets a person one reply too late, and the checker says so.*

![A finished visit card with the job, time, address and price](docs/visit-card.png)
*What was booked, and what the technician needs to know.*

## How it works

```mermaid
flowchart LR
  A[Caller] <--> B[Voice agent<br>OpenAI]
  B --> C[Code checks the address,<br>time and read-back]
  C --> D[Visit card]
  A -->|"caller's words"| E[Claude picks a rule]
  E --> F[Code decides:<br>on time, late or missed]
```

Code refuses a booking until the address and time are read back and the caller answers.

## Test results

The checker read 26 home service lines three times each.

- All 10 lines that needed a person right away were right every time.
- 25 of 26 lines were right in all three runs.
- **Gap:** "Friday's fine", said during a price dispute, was marked as a complaint once.
- **Gap:** in the recorded AC call, replies took 3 seconds on average. That's slow for a phone call.

## What's made up

The company, prices, bookings and dispatcher. The gas call is scripted. Callers are AI-generated. Live calls are by invitation.

## Run it

With Node 24: `npm install`, then `npm run dev`. The samples need no keys.
