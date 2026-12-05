#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "KHGameMode.generated.h"

class SWidget;

/**
 * Default game mode. For now its one job is the start of a new game: if no player character has
 * been chosen yet, it puts the picker on screen and waits for a choice before handing input back.
 */
UCLASS()
class KNIGHTHOUSEUE5_API AKHGameMode : public AGameModeBase
{
	GENERATED_BODY()

public:
	virtual void PostLogin(APlayerController* NewPlayer) override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

	/** Shows the picker even if a character is already chosen (e.g. from a "New Game" menu). */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Player")
	void ShowCharacterSelect(APlayerController* ForPlayer);

private:
	void HandleCharacterPicked(FName CharacterId, TWeakObjectPtr<APlayerController> ForPlayer);
	void CloseCharacterSelect(APlayerController* ForPlayer);

	TSharedPtr<SWidget> CharacterSelectWidget;
};
