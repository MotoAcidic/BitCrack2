#BitCrack 2 Selection Menu
import localDB
import api

def eula():
    print("[1] You agree that the Owner takes no Responsibility for the actions you perform with this program.")
    print("[0] Exit")

def menu():
    print("[1] Use local DataBase for checking balances. (FAST)")
    print("[1] Use api for checking balances. (SLOW)")
    print("[0] Exit")

eula()
eulaOptions = int(input("Press 1 to Agree or 0 to Exit."))

while eulaOptions != 0:
    if eulaOptions == 1:
        print("Thank you for not being stupid.")
        menu()
        menuOptions = int(input("Choose the cracking option to proced with."))
        if menuOptions == 1:
            exec(open('localDB.py').read())
    elif eulaOptions == 0:
        print("Wrong answer peon")
        exit

