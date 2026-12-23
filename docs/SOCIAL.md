# Social posts (drafts, for a person to post)

One post on X and one on LinkedIn, both saying it is for the Night Shift hackathon and tagging all three sponsors. Attach the demo film, or `docs/img/morning-report.png` (the morning report from the unattended six-hour night) with a screenshot of the Telegram bot on your phone. Put both links in the submission. Check every number against the published run before posting, and pick the tagged accounts from the suggestions so the tags really link.

## X

> Our AI night crew caught its own evidence lying.
>
> Our checks cleared an alert. Then Tirion found the attack path they missed.
>
> The morning report comes to Telegram. Ask the bot why.
>
> For the Night Shift hackathon @WeMakeDevs @SonarSource @FutureAGI_
>
> https://yellow-bay-01ef3de0f.4.azurestaticapps.net

The site links to the repo. X counts any link as 23 characters, so this fits in 280.

## LinkedIn

> Our AI night crew caught its own evidence lying.
>
> I built Lucubra for the Night Shift hackathon. While you sleep, it goes through your security alerts and works out which ones really affect your app.
>
> In a rehearsal, our checks cleared an alert about a popular library: "the app never uses the dangerous part." Then Tirion, whose job on the crew is to prove the others wrong, came back with an attack path we had missed. We dug in and found that our own test had never been able to see calls to that library. The all-clear was empty. We fixed the test, and now it must prove it can see before its answer counts.
>
> That is the idea of the project: no answer counts because an agent said so. It needs separate kinds of evidence, someone trying to break it, and a signed log anyone can check.
>
> In the morning you get one page: what needs you, what went wrong, and what you could sleep through.
>
> It also comes to your phone. A Telegram bot sends the same report with a voice note of about ten seconds, and then you can ask it things. "/why" and an advisory shows the evidence behind that answer. "/verify" checks the signed log on the spot. The bot only answers the chat you paired, and it can only read: it cannot merge, run or change anything.
>
> Tirion wrote a good part of the code and writes the fixes. Omega keeps the night going after a crash. SonarQube judges the code, and when it went red on us, we fixed the code and left the gate alone.
>
> Try it in your browser. Pick the two real alerts out of seven, or try to tamper with the signed log: https://yellow-bay-01ef3de0f.4.azurestaticapps.net
>
> Code: https://github.com/guglxni/lucubra
>
> Thank you to WeMakeDevs, Sonar and Future AGI. #NightShift

## Reply on X, under the first post

> The Telegram bot, up close:
>
> /needs: what is waiting for you
> /wrong: what failed overnight
> /why CVE-2021-44906: the evidence for that answer
> /verify: checks the signed log
>
> Plus a short voice note. It is read only, so it cannot merge or change anything.
