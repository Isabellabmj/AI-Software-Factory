# Lommeregner

Lommeregneren kører i terminalen med Python 3 og bruger kun standardbiblioteket.

## Start programmet

Kør fra projektets rodmappe:

```sh
python products/calculator/calculator.py
```

Vælg `+` (addition), `-` (subtraktion), `*` (multiplikation) eller `/`
(division), og indtast de to tal. Du kan bruge komma eller punktum i
decimaltal, f.eks. `-1,5` eller `-1.5`. Resultatet vises med punktum som
decimaltegn. Efter hver beregning kan du vælge en ny operation. Skriv `q`
ved en hvilken som helst prompt for at afslutte.

## Kør tests

Kør fra projektets rodmappe:

```sh
python -B -m unittest discover -s products/calculator -v
```
