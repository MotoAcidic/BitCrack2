# BitCrack 2
# Made with random thoughts if this could work by MotoAcidic (TFinch)

import os
import sys
sys.path.append('utils/')

def eula():
    print("[1] You agree that the Owner takes no Responsibility for the actions you perform with this program. ")
    print("[0] Exit")

def menu():
    print("[1] Use local DataBase for checking balances. (FAST) ")
    print("[2] Use api for checking balances. (SLOW) ")
    print("[0] Exit")

eula()
print("-----------------------------------------------------------")
eulaOptions = int(input("Press 1 to Agree or 0 to Exit. "))
print("-----------------------------------------------------------")

while eulaOptions != 0:
	if eulaOptions == 1:
		print("-----------------------------------------------------------")
		print("Thank you for not being stupid.")
		print("-----------------------------------------------------------")
		menu()
		menuOptions = int(input("Choose the cracking option to proced with. "))
		if menuOptions == 1:
			import localDB.py
			exec(open('utils/localDB.py').read())
		elif menuOptions == 2:
			import api.py
			exec(open('utils/api.py').read())
		exit
	elif eulaOptions == 0:
		print("-----------------------------------------------------------")
		print("Wrong answer peon")
		print("-----------------------------------------------------------")
		exit