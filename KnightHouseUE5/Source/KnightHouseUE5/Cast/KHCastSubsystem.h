#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "KHCastTypes.h"
#include "KHCastSubsystem.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FKHOnPlayerCharacterChanged, FName, CharacterId);

/**
 * Loads <repo>/data/cast_seed.json at startup (Content/Data/cast_seed.json in a packaged build). The file is plain JSON on purpose: personalities,
 * bedroom assignments and lore can be edited and reloaded (console: KH.Cast.Reload) with no C++
 * rebuild. The Node sidecars read the same file.
 *
 * Also owns "who is the player": chosen on the picker screen at the start of a new game
 * (AKHGameMode shows it), kept in a save slot, and changeable with KH.Player.Select / .Reset.
 */
UCLASS()
class KNIGHTHOUSEUE5_API UKHCastSubsystem : public UGameInstanceSubsystem
{
	GENERATED_BODY()

public:
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;

	/** Re-reads cast_seed.json. Returns false (and keeps the previous cast) if the file is invalid. */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Cast")
	bool ReloadCast();

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	bool GetCharacter(FName Id, FKHCharacterSeed& OutCharacter) const;

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	const TArray<FKHCharacterSeed>& GetAllCharacters() const { return Characters; }

	/** The human residents, ordered by bedroom number (Kelsey and Taran share bedroom 1). */
	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	TArray<FKHCharacterSeed> GetResidents() const;

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	TArray<FKHCharacterSeed> GetGroupMembers(FName Group) const;

	/** Family members flagged as allies of Id (sibling loyalty). */
	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	TArray<FName> GetAllies(FName Id) const;

	/** The character's partner, or NAME_None. */
	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	FName GetPartner(FName Id) const;

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	FName GetHouseOwnerId() const { return HouseOwnerId; }

	UFUNCTION(BlueprintPure, Category = "Knight House|Cast")
	FName GetHousePetId() const { return HousePetId; }

	// ---- player character ------------------------------------------------------------

	/** Who may be picked at the start of a new game (playerSelection.eligible; humans only). */
	UFUNCTION(BlueprintPure, Category = "Knight House|Player")
	TArray<FKHCharacterSeed> GetSelectableCharacters() const;

	UFUNCTION(BlueprintPure, Category = "Knight House|Player")
	bool IsSelectable(FName Id) const;

	/** False until the player has picked (or cast_seed.json pins playerCharacterId). */
	UFUNCTION(BlueprintPure, Category = "Knight House|Player")
	bool HasPlayerCharacter() const { return !PlayerCharacterId.IsNone(); }

	/** NAME_None until a character has been picked. */
	UFUNCTION(BlueprintPure, Category = "Knight House|Player")
	FName GetPlayerCharacterId() const { return PlayerCharacterId; }

	/** Sets and saves the player character. Returns false if Id is not selectable. */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Player")
	bool SelectPlayerCharacter(FName Id);

	/** New game: forget the saved choice so the picker is shown again. */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Player")
	void ClearPlayerCharacter();

	/** Fired when the player character is chosen or cleared (NAME_None). */
	UPROPERTY(BlueprintAssignable, Category = "Knight House|Player")
	FKHOnPlayerCharacterChanged OnPlayerCharacterChanged;

	static FString GetCastSeedPath();

private:
	void ResolvePlayerCharacter();

	UPROPERTY()
	TArray<FKHCharacterSeed> Characters;

	TMap<FName, int32> IndexById;
	FName HouseOwnerId;
	FName HousePetId;

	/** "residents", "all_humans", or "list" with SelectableIds filled. */
	FName SelectableMode;
	TSet<FName> SelectableIds;
	/** playerCharacterId from cast_seed.json: when set it wins over the picker and the save. */
	FName PinnedPlayerCharacterId;
	FName PlayerCharacterId;
};
