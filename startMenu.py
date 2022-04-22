#BitCrack 2 Selection Menu
# Made with random thoughts if this could work by MotoAcidic (TFinch)

def eula():
    print("[1] You agree that the Owner takes no Responsibility for the actions you perform with this program. ")
    print("[0] Exit")

def menu():
    print("[1] Use local DataBase for checking balances. (FAST) ")
    print("[2] Use api for checking balances. (SLOW) ")
    print("[0] Exit")

eula()
eulaOptions = int(input("Press 1 to Agree or 0 to Exit."))

while eulaOptions != 0:
    if eulaOptions == 1:
        print("Thank you for not being stupid.")
        menu()
        menuOptions = int(input("Choose the cracking option to proced with."))
        if menuOptions == 1:
            import localDB
            exec(open('localDB.py').read())
            exit
        elif menuOptions == 2:
            import api
            exec(open('api.py').read())
            exit
    elif eulaOptions == 0:
        print("Wrong answer peon")
        exit