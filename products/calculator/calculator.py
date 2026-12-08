"""En interaktiv lommeregner til terminalen."""

from decimal import Decimal, DecimalException, InvalidOperation
from operator import add, mul, sub, truediv


OPERATIONS = {"+": add, "-": sub, "*": mul, "/": truediv}


def read_number(prompt):
    while True:
        value = input(prompt).strip().lower()
        if value == "q":
            return None

        try:
            number = Decimal(value.replace(",", "."))
        except InvalidOperation:
            pass
        else:
            if number.is_finite():
                return number

        print("Ugyldigt tal. Prøv igen, f.eks. med -1,5 eller 2.")


def main():
    print("Lommeregner. Skriv q for at afslutte.")
    try:
        while True:
            choice = input("Vælg en operation (+, -, *, /): ").strip().lower()
            if choice == "q":
                break
            if choice not in OPERATIONS:
                print("Ugyldig operation. Vælg +, -, * eller /.")
                continue

            first = read_number("Første tal: ")
            if first is None:
                break
            second = read_number("Andet tal: ")
            if second is None:
                break

            if choice == "/" and second.is_zero():
                print("Fejl: Du kan ikke dividere med 0.")
                continue

            try:
                result = OPERATIONS[choice](first, second)
            except DecimalException:
                print("Fejl: Beregningen overskrider lommeregnerens talområde.")
            else:
                print(f"Resultat: {result}")
    except (EOFError, KeyboardInterrupt):
        print()

    print("Farvel!")


if __name__ == "__main__":
    main()
