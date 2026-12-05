#pragma once

#include "CoreMinimal.h"
#include "GameFramework/SaveGame.h"
#include "KHProfileSave.generated.h"

/** Small per-profile save: which character the player chose at the start of the game. */
UCLASS()
class KNIGHTHOUSEUE5_API UKHProfileSave : public USaveGame
{
	GENERATED_BODY()

public:
	UPROPERTY()
	FName PlayerCharacterId;
};
