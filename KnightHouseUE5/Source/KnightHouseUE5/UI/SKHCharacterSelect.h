#pragma once

#include "CoreMinimal.h"
#include "Widgets/DeclarativeSyntaxSupport.h"
#include "Widgets/SCompoundWidget.h"
#include "Cast/KHCastTypes.h"

DECLARE_DELEGATE_OneParam(FKHOnCharacterPicked, FName /*CharacterId*/);

/**
 * Full-screen "Who are you playing as?" picker shown at the start of a new game.
 * Plain Slate so it works before any UMG assets exist; replace with a styled UMG screen later
 * by calling UKHCastSubsystem::SelectPlayerCharacter from it.
 */
class SKHCharacterSelect : public SCompoundWidget
{
public:
	SLATE_BEGIN_ARGS(SKHCharacterSelect) {}
		SLATE_ARGUMENT(TArray<FKHCharacterSeed>, Characters)
		/** id of the house owner, to label her card. */
		SLATE_ARGUMENT(FName, HouseOwnerId)
		SLATE_EVENT(FKHOnCharacterPicked, OnPicked)
	SLATE_END_ARGS()

	void Construct(const FArguments& InArgs);
	virtual bool SupportsKeyboardFocus() const override { return true; }

private:
	FKHOnCharacterPicked OnPicked;
};
