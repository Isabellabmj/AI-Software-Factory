# Skak

Åbn `index.html` direkte i en browser. Spillet kører lokalt uden server, installation eller eksterne biblioteker.

Vælg modstander under **Modstander** og start et nyt spil med **Nyt spil**. I spiltypen **Menneske** deler to spillere samme computer. I spiltypen **Computer** spiller du hvid, og computeren spiller sort ved automatisk at vælge et tilfældigt lovligt træk.

Hvid starter. Vælg en af dine brikker, og vælg derefter et tomt felt eller et felt med en modstanders brik. Ved en flytning til et felt med en modstanders brik fjernes modstanderens brik. Derefter skifter turen. Du kan vælge en anden af dine brikker eller trykke på den valgte brik igen for at ophæve valget. Med tastatur bruges Tab til at skifte felt og Enter eller mellemrum til at vælge.

Brikkerne følger deres almindelige bevægelsesregler, inklusive rokade, en passant og bondeforvandling. Ved en bondeforvandling i browseren kan du vælge dronning, tårn, løber eller springer (ukendte valg bliver dronning). Ved et ulovligt træk vises en fejl, og du kan vælge et andet felt. Spillet viser skak og afsluttes ved skakmat, pat eller når en spillers tid udløber.

Begge spillere starter med 60:00 på deres egen spiltimer. Kun spilleren i træk tæller ned. Timeren stopper, når spillet er slut, og den resterende tid gemmes sammen med resten af spiltilstanden.

Du kan gemme spillet lokalt med knappen **Gem spil** og fortsætte senere med **Indlæs spil**. Der er én gemmeplads, så en ny gemning overskriver den forrige. Gemningen indeholder også valgt spiltype. Hvis der ikke findes en gemning, vises beskeden `Der findes ikke et gemt spil`.

## Automatiserede tests

Brug Node.js 18 eller nyere. Kør fra workspace-roden:

```sh
node --test products/chess/game.test.js
```

Testene dækker startpositioner, valg, alle briktypers bevægelser, erobring, turskifte, rokade, en passant, bondeforvandling, spiltimer, gem/indlæs, skak, skakmat, pat og computermodstanderens lovlige tilfældige træk. Grænsefladetesten kører browserens scripts med en simuleret DOM.
